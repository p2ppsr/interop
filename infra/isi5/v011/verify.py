#!/usr/bin/env python3
"""Replay the independent ISI-5 V011 overlay delivery observation using tshark."""

import base64
import hashlib
import json
from ipaddress import ip_address
from pathlib import Path
import re
import subprocess
import sys

CONTROLS = {'oneByteChangedSubmission': 'FAIL', 'duplicateLaneDelivery': 'FAIL', 'hostToHostConnection': 'FAIL',
            'otherHostsDatabase': 'FAIL', 'secondOutputAfterRepeat': 'FAIL', 'missingObservation': 'BLOCKED'}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def hash256(raw):
    return hashlib.sha256(hashlib.sha256(raw).digest()).digest()


def display(raw):
    return raw[::-1].hex()


class Reader:
    def __init__(self, raw):
        self.raw, self.at = raw, 0

    def take(self, size):
        if size < 0 or self.at + size > len(self.raw):
            raise ValueError('structure runs past its bytes')
        self.at += size
        return self.raw[self.at - size:self.at]

    def varint(self):
        first = self.take(1)[0]
        if first < 0xfd:
            return first
        return int.from_bytes(self.take({0xfd: 2, 0xfe: 4, 0xff: 8}[first]), 'little')

    def done(self):
        return self.at == len(self.raw)


def encode_varint(value):
    if value < 0xfd:
        return bytes([value])
    for marker, size in ((0xfd, 2), (0xfe, 4), (0xff, 8)):
        if value < 1 << (8 * size):
            return bytes([marker]) + value.to_bytes(size, 'little')
    raise ValueError('value exceeds a variable-length integer')


def raw_from_extended(extended):
    """The standard serialization of an Extended Format (BRC-30) transaction."""
    reader = Reader(extended)
    version = reader.take(4)
    if reader.take(6) != bytes.fromhex('0000000000ef'):
        raise ValueError('fixture is not Extended Format')
    inputs = reader.varint()
    out = [version, encode_varint(inputs)]
    for _ in range(inputs):
        outpoint = reader.take(36)
        script = reader.take(reader.varint())
        sequence = reader.take(4)
        reader.take(8)                      # the spent output's satoshis
        reader.take(reader.varint())        # the spent output's locking script
        out += [outpoint, encode_varint(len(script)), script, sequence]
    outputs = reader.varint()
    out.append(encode_varint(outputs))
    for _ in range(outputs):
        satoshis = reader.take(8)
        script = reader.take(reader.varint())
        out += [satoshis, encode_varint(len(script)), script]
    out.append(reader.take(4))
    if not reader.done():
        raise ValueError('fixture has bytes after its lock time')
    return b''.join(out)


def streams(pcap, client, server=None, port=None, before=None):
    """Each TCP connection of client's, reassembled in both directions: what
    client sent ('request') and what came back ('response'). With server and
    port, only client's connections to that port of that server."""
    family = 'ip' if client.version == 4 else 'ipv6'
    scope = f'tcp.len > 0 && {family}.addr == {client}'
    if server is not None:
        scope += f' && {family}.addr == {server} && tcp.port == {port}'
    if before is not None:
        scope += f' && frame.time_epoch < {before}'
    fields = ('tcp.stream', f'{family}.src', f'{family}.dst', 'tcp.srcport', 'tcp.dstport', 'tcp.seq_raw', 'tcp.len', 'tcp.payload')
    command = ['tshark', '-n', '-r', str(pcap), '-Y', scope, '-T', 'fields']
    for field in fields:
        command.extend(['-e', field])
    capture = subprocess.run(command, check=True, capture_output=True, text=True, timeout=120)
    flows = {}
    for line in capture.stdout.splitlines():
        stream, source, destination, from_port, to_port, seq, size, raw = line.split('\t')
        chunk = bytes.fromhex(raw.replace(':', ''))
        if len(chunk) != int(size):
            raise ValueError('TCP payload length does not match the capture')
        sent = ip_address(source) == client and (port is None or int(to_port) == port)
        flow = flows.setdefault(int(stream), {})
        if sent:
            flow.setdefault('peer', f'{destination}:{to_port}')
            flow.setdefault('local', int(from_port))
        flow.setdefault('request' if sent else 'response', []).append((int(seq), chunk))

    assembled = {}
    for stream, sides in flows.items():
        assembled[stream] = {'peer': sides.pop('peer', None), 'local': sides.pop('local', None)}
        for side, segments in sides.items():
            anchor = segments[0][0]
            offsets = [((seq - anchor + 2**31) % 2**32 - 2**31, chunk) for seq, chunk in segments]
            offsets.sort(key=lambda item: item[0])
            first_offset = offsets[0][0]
            data = bytearray()
            for offset, chunk in offsets:
                start = offset - first_offset
                if start > len(data):
                    raise ValueError('TCP capture has a gap')
                overlap = min(len(data) - start, len(chunk))
                if data[start:start + overlap] != chunk[:overlap]:
                    raise ValueError('TCP capture has inconsistent retransmissions')
                data.extend(chunk[overlap:])
            assembled[stream][side] = bytes(data)
    return assembled


def head(data, at):
    end = data.find(b'\r\n\r\n', at)
    if end < 0:
        raise ValueError('HTTP message has no end of headers')
    lines = data[at:end].decode('latin-1').split('\r\n')
    headers = {}
    for line in lines[1:]:
        name, _, value = line.partition(':')
        headers[name.strip().lower()] = value.strip()
    return lines[0], headers, end + 4


def body(data, at, headers, to_end=False):
    if 'chunked' in headers.get('transfer-encoding', '').lower():
        out = bytearray()
        while True:
            end = data.find(b'\r\n', at)
            if end < 0:
                raise ValueError('HTTP chunk has no size line')
            size = int(data[at:end].split(b';')[0], 16)
            at = end + 2
            if at + size + 2 > len(data):
                raise ValueError('HTTP chunk runs past the capture')
            out += data[at:at + size]
            at += size + 2
            if size == 0:
                return bytes(out), at
    if 'content-length' not in headers and to_end:
        return data[at:], len(data)         # a body the server ends by closing
    size = int(headers.get('content-length', '0'))
    if at + size > len(data):
        raise ValueError('HTTP body runs past the capture')
    return data[at:at + size], at + size


def verdict(checks):
    """FAIL for an observed contradiction, BLOCKED for a missing observation, else PASS."""
    if any(item is False for item in checks):
        return 'FAIL'
    return 'BLOCKED' if any(item is None for item in checks) else 'PASS'




def submissions(pcap, host, port):
    """Every HTTP request the capture holds whole on connections to the host's
    port, from any client, with its headers and body and the response's
    status and body. A connection the capture joined midway is not read; the
    second value counts those."""
    family = 'ip' if host.version == 4 else 'ipv6'
    clients = subprocess.run(
        ['tshark', '-n', '-r', str(pcap), '-Y', f'tcp.dstport == {port} && {family}.dst == {host} && tcp.len > 0',
         '-T', 'fields', '-e', f'{family}.src'], check=True, capture_output=True, text=True, timeout=60)
    result, skipped = [], 0
    for client in sorted(set(clients.stdout.split())):
        for stream, sides in sorted(streams(pcap, ip_address(client), host, port).items()):
            request, response = sides.get('request', b''), sides.get('response', b'')
            if not re.match(rb'[A-Z]+ \S+ HTTP/1\.[01]\r\n', request):
                skipped += 1
                continue
            at, back = 0, 0
            while at < len(request):
                try:
                    line, headers, at = head(request, at)
                    sent, at = body(request, at, headers)
                except ValueError:
                    break                   # the capture ended inside this request
                method, uri, _ = line.split(' ', 2)
                status, answer = None, b''
                try:
                    reply, reply_headers, after = head(response, back)
                    status = int(reply.split(' ', 2)[1])
                    answer, back = body(response, after, reply_headers, to_end=True)
                except (ValueError, IndexError):
                    back = len(response)    # not observed whole; nothing after it is paired
                result.append({'client': client, 'method': method, 'uri': uri, 'headers': headers,
                               'body': sent, 'status': status, 'answer': answer})
    return result, skipped


def lane_bytes(pcap, receivers, port, before=None):
    """What the lane carried: one (sender, bytes) pair per connection to a
    receiver's lane port, only segments captured before `before` when given."""
    carried = []
    for receiver in receivers:
        version = 'ip' if receiver.version == 4 else 'ipv6'
        listing = subprocess.run(
            ['tshark', '-n', '-r', str(pcap), '-Y', f'tcp.dstport == {port} && {version}.dst == {receiver} && tcp.len > 0',
             '-T', 'fields', '-e', f'{version}.src'], check=True, capture_output=True, text=True, timeout=60)
        for sender in sorted(set(listing.stdout.split())):
            for _, sides in sorted(streams(pcap, ip_address(sender), receiver, port, before).items()):
                carried.append((sender, sides.get('request', b'')))
    return carried


def delivered(lane, beef, edge):
    """The lane carried the frozen object exactly once, whole on one
    connection, from the delivery edge."""
    if not lane or not any(data for _, data in lane):
        return 'BLOCKED'
    copies = sum(data.count(beef) for _, data in lane)
    carriers = [sender for sender, data in lane if beef in data]
    return verdict([copies == 1, all(str(ip_address(sender)) in edge for sender in carriers)])


def admitted(answer, topic):
    try:
        return json.loads(answer)[topic]['outputsToAdmit'] == [0]
    except (ValueError, KeyError, TypeError):
        return False


def named_topics(header):
    """The topics an x-topics header names, and the form it used: BRC-22's
    JSON array, or the comma-separated list both engines also read."""
    if header is None:
        return None, None
    try:
        value = json.loads(header)
        if isinstance(value, list) and all(isinstance(item, str) for item in value):
            return value, 'json-array'
    except ValueError:
        pass
    return [item.strip() for item in header.split(',')], 'comma-list'


def submitted(received, beef, topic, bridge):
    """The receiving host was handed the frozen object, by its bridge alone,
    on its BRC-22 route, and its first answer admits output 0 of the topic."""
    posts = [item for item in received if item['method'] == 'POST' and item['uri'].split('?')[0].endswith('/submit')]
    if not posts:
        return 'BLOCKED'
    first = posts[0]                        # a response not observed whole is missing, not wrong
    checks = [None if first['status'] is None else first['status'] == 200 and admitted(first['answer'], topic)]
    for item in posts:
        topics, _ = named_topics(item['headers'].get('x-topics'))
        checks += [item['body'] == beef, topics == [topic], item['client'] == bridge]
    return verdict(checks)


def no_other_route(received, skipped, crossings, outbound, allowed, peers, database):
    """Nothing reached the receiving host but its bridge and the observer; it
    opened connections only to its own bridge and its database; the two hosts
    exchanged no packet of any protocol; and what it sent its database never
    names the other host's."""
    if not received or skipped:
        return 'BLOCKED'                    # no traffic read, or a connection the capture could not read
    return verdict([crossings == 0, all(item['client'] in allowed for item in received),
                    all(peer.rsplit(':', 1)[0] in peers for peer, _ in outbound),
                    not any(database in data for _, data in outbound)])


def outputs(answer):
    listing = json.loads(answer)
    if not isinstance(listing, dict) or listing.get('type') != 'output-list' or not isinstance(listing.get('outputs'), list):
        raise ValueError('not a lookup output list')
    found = []
    for item in listing['outputs']:
        beef = item['beef']                 # a byte array, or the base64 text Go gives a byte slice
        found.append((item['outputIndex'], base64.b64decode(beef) if isinstance(beef, str) else bytes(beef)))
    return found


def holds_once(answer, raw):
    """A lookup answer with exactly one output, index 0, whose BEEF holds the transaction."""
    if answer is None:
        return None
    try:
        found = outputs(answer)
    except (ValueError, KeyError, TypeError, AttributeError):
        return False
    return len(found) == 1 and found[0][0] == 0 and raw in found[0][1]


def empty(answer):
    if answer is None:
        return None
    try:
        return outputs(answer) == []
    except (ValueError, KeyError, TypeError, AttributeError):
        return False


def optional(path):
    return path.read_bytes() if path.exists() else None


def verify(directory):
    plan_bytes = (directory / 'plan.json').read_bytes()
    if digest(plan_bytes) != (directory / 'plan.sha256').read_text().strip():
        raise ValueError('frozen plan digest differs')
    plan = json.loads(plan_bytes)
    if plan['schema'] != 'tpnil-isi5-v011-overlay-plan@1.0.0' or plan['lanePort'] != 9171 or plan['hostPort'] != 8080:
        raise ValueError('unexpected V011 plan contract')
    beef = (directory / 'fixture.beef').read_bytes()
    if not beef or len(beef) != plan['fixtureBytes'] or digest(beef) != plan['fixtureSha256']:
        raise ValueError('submitted object differs from the frozen plan')
    raw = raw_from_extended((directory / 'fixture.ef').read_bytes())
    if display(hash256(raw)) != plan['fixtureTxid'] or raw not in beef:
        raise ValueError('the frozen object does not hold the fixture transaction')
    for name in ('lane', 'host'):
        if not re.search(r'^0 packets dropped by kernel$', (directory / f'capture-{name}.txt').read_text(), re.M):
            raise ValueError(f'the {name} capture did not report zero kernel drops')
        if (directory / f'{name}.pcap').stat().st_size > 16 * 1024 * 1024:
            raise ValueError(f'the {name} capture exceeds the declared 16 MiB evidence bound')
    topic = plan['topic']
    host_a, host_b = ip_address(plan['hostAAddress']), ip_address(plan['hostBAddress'])
    family = 'ip' if host_b.version == 4 else 'ipv6'
    crossing = subprocess.run(
        ['tshark', '-n', '-r', str(directory / 'host.pcap'), '-Y', f'{family}.addr == {host_a} && {family}.addr == {host_b}',
         '-T', 'fields', '-e', 'frame.number'], check=True, capture_output=True, text=True, timeout=60)
    crossings = len(crossing.stdout.split())
    received, skipped = submissions(directory / 'host.pcap', host_b, plan['hostPort'])
    # Connections the receiving host opened itself (its end is not its
    # service port): the peer, and what the host sent on them.
    outbound = [(sides['peer'], sides.get('request', b''))
                for _, sides in sorted(streams(directory / 'host.pcap', host_b).items())
                if sides.get('peer') and sides.get('local') != plan['hostPort']]
    receivers = [ip_address(value) for value in plan['laneReceiverAddresses']]
    repeated = float((directory / 'repeat-time.txt').read_text())
    lane = lane_bytes(directory / 'lane.pcap', receivers, plan['lanePort'], repeated)
    lane_all = lane_bytes(directory / 'lane.pcap', receivers, plan['lanePort'])
    edge = [str(ip_address(value)) for value in plan['deliveryEdgeAddresses']]
    allowed = [plan['receivingBridgeAddress'], plan['observerAddress']]
    peers = [plan['receivingBridgeAddress'], plan['databaseAddress']]
    other = plan['otherHostDatabase'].encode()
    look = {name: optional(directory / f'lookup-{name}.json')
            for name in ('a-before', 'b-before', 'a-after', 'b-after', 'a-repeat', 'b-repeat')}

    def lookups(found):
        return verdict([empty(found['a-before']), empty(found['b-before']),
                        holds_once(found['a-after'], raw), holds_once(found['b-after'], raw)])

    def repeat(found):
        return verdict([holds_once(found['a-repeat'], raw), holds_once(found['b-repeat'], raw)])

    def route(crossed, opened):
        return no_other_route(received, skipped, crossed, opened, allowed, peers, other)

    assertions = {
        'v011DeliveredOnLane': delivered(lane, beef, edge),
        'v011SubmittedToEngine': submitted(received, beef, topic, plan['receivingBridgeAddress']),
        'v011NoOtherRoute': route(crossings, outbound),
        'v011Lookup': lookups(look),
        'v011RepeatAdmitsNothing': repeat(look),
    }
    controls = {key: 'BLOCKED' for key in CONTROLS}
    if all(value == 'PASS' for value in assertions.values()):
        first = next(item for item in received
                     if item['method'] == 'POST' and item['uri'].split('?')[0].endswith('/submit'))
        changed = [dict(item, body=bytes([item['body'][0] ^ 1]) + item['body'][1:]) if item is first else item
                   for item in received]
        doubled = json.loads(look['b-repeat'])
        doubled['outputs'] = doubled['outputs'] * 2
        controls = {
            'oneByteChangedSubmission': submitted(changed, beef, topic, plan['receivingBridgeAddress']),
            'duplicateLaneDelivery': delivered(lane + lane, beef, edge),
            'hostToHostConnection': route(crossings + 1, outbound),
            'otherHostsDatabase': route(crossings, outbound + [(f"{plan['databaseAddress']}:27017", b'$db\x00' + other)]),
            'secondOutputAfterRepeat': repeat(dict(look, **{'b-repeat': json.dumps(doubled).encode()})),
            'missingObservation': submitted([], beef, topic, plan['receivingBridgeAddress']),
        }
    posts = [item for item in received if item['method'] == 'POST' and item['uri'].split('?')[0].endswith('/submit')]
    return {
        'claim': 'INFRASTRUCTURE_QUALIFICATION_ONLY',
        'assertion': 'ISI-5-V011 overlay delivery between engines',
        'outcome': verdict([value == 'PASS' or (None if value == 'BLOCKED' else False) for value in assertions.values()]),
        'assertions': assertions,
        'planSha256': digest(plan_bytes),
        'laneCaptureSha256': digest((directory / 'lane.pcap').read_bytes()),
        'hostCaptureSha256': digest((directory / 'host.pcap').read_bytes()),
        'fixtureBytes': len(beef),
        'fixtureSha256': digest(beef),
        'topic': topic,
        'laneBeforeRepeat': [{'sender': sender, 'bytes': len(data), 'copies': data.count(beef)} for sender, data in lane],
        'laneCopiesInAll': sum(data.count(beef) for _, data in lane_all),
        'connectionsOpenedByReceivingHost': sorted({peer for peer, _ in outbound}),
        'submissions': [{'client': item['client'], 'status': item['status'], 'bytes': len(item['body']),
                         'sha256': digest(item['body']), 'topicsForm': named_topics(item['headers'].get('x-topics'))[1],
                         'answer': item['answer'].decode('utf-8', 'replace')[:400]} for item in posts],
        'requestsToReceivingHost': len(received),
        'hostToHostPackets': crossings,
        'connectionsJoinedMidway': skipped,
        'controls': controls,
    }


if __name__ == '__main__':
    result = verify(Path(sys.argv[1]))
    print(json.dumps(result, indent=2, sort_keys=True))
    sys.exit(0 if result['outcome'] == 'PASS' and result['controls'] == CONTROLS else 1)
