#!/usr/bin/env python3
"""Replay the independent ISI-5 V010 repair-under-loss observation using tshark."""

import hashlib
import json
from ipaddress import ip_address
from pathlib import Path
import re
import subprocess
import sys

CONTROLS = {'oneTransactionMissing': 'FAIL', 'oneTransactionTwice': 'FAIL', 'oneByteChanged': 'FAIL',
            'otherLossRate': 'FAIL', 'noLossApplied': 'BLOCKED', 'noFixtureRetransmitted': 'BLOCKED',
            'missingObservation': 'BLOCKED'}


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


def verdict(checks):
    """FAIL for an observed contradiction, BLOCKED for a missing observation, else PASS."""
    if any(item is False for item in checks):
        return 'FAIL'
    return 'BLOCKED' if any(item is None for item in checks) else 'PASS'






def extended_end(data, at):
    """Where the Extended Format (BRC-30) transaction that starts at `at` ends."""
    reader = Reader(data)
    reader.at = at
    reader.take(4)
    if reader.take(6) != bytes.fromhex('0000000000ef'):
        raise ValueError('lane bytes are not an Extended Format transaction')
    for _ in range(reader.varint()):
        reader.take(36)
        reader.take(reader.varint())
        reader.take(12)
        reader.take(reader.varint())
    for _ in range(reader.varint()):
        reader.take(8)
        reader.take(reader.varint())
    reader.take(4)
    return reader.at


def lane_transactions(pcap, receivers, port):
    """Every transaction the lane carried, in order per connection, with the
    sender of its connection. A connection whose bytes do not divide into
    whole transactions raises: the lane carried something else."""
    carried = []
    for receiver in receivers:
        version = 'ip' if receiver.version == 4 else 'ipv6'
        listing = subprocess.run(
            ['tshark', '-n', '-r', str(pcap), '-Y', f'tcp.dstport == {port} && {version}.dst == {receiver} && tcp.len > 0',
             '-T', 'fields', '-e', f'{version}.src'], check=True, capture_output=True, text=True, timeout=120)
        for sender in sorted(set(listing.stdout.split())):
            for _, sides in sorted(streams(pcap, ip_address(sender), receiver, port).items()):
                data, at = sides.get('request', b''), 0
                while at < len(data):
                    end = extended_end(data, at)
                    carried.append((sender, data[at:end]))
                    at = end
    return carried


def datagrams(pcap, expression):
    """The UDP payload of every datagram the expression selects."""
    listed = subprocess.run(['tshark', '-n', '-r', str(pcap), '-Y', expression, '-T', 'fields', '-e', 'udp.payload'],
                            check=True, capture_output=True, text=True, timeout=120)
    return [bytes.fromhex(line.replace(':', '')) for line in listed.stdout.splitlines()]


def netem(qdiscs):
    """The loss rate, in percent, and the packets dropped by the link's netem queue."""
    for item in qdiscs or []:
        if item.get('kind') == 'netem':
            rate = ((item.get('options') or {}).get('loss-random') or {}).get('loss')
            return (None if rate is None else rate * 100), item.get('drops')
    return None, None


def loss_applied(rate, dropped, declared):
    """The link's loss was the declared one, and it dropped at least one packet."""
    if rate is None:
        return 'BLOCKED'
    return verdict([abs(rate - declared) < 0.01, None if not dropped else True])


def repaired(requests, answers, resent):
    """While the loss was in force the delivery edge asked for repair, the
    retransmission endpoint answered, and it sent the fabric a frame that
    carries one of the transactions submitted under the loss."""
    return verdict([None if not requests else True, None if not answers else True, None if not resent else True])


def once_each(carried, fixtures, edge):
    """Every fixture crossed the lane exactly once, unchanged, from the delivery edge, and nothing else did."""
    if not carried:
        return 'BLOCKED'
    seen = {}
    for _, raw in carried:
        seen[digest(raw)] = seen.get(digest(raw), 0) + 1
    wanted = {digest(raw) for raw in fixtures}
    return verdict([set(seen) == wanted, all(count == 1 for count in seen.values()),
                    all(str(ip_address(sender)) in edge for sender, _ in carried)])


def mined(fixtures, listings):
    """The processor lists every fixture in a subtree of a block it mined during the run."""
    if not listings:
        return 'BLOCKED'
    listed = set()
    try:
        for block in listings.values():
            if set(block['subtrees']) != set(block['block']['subtrees']):
                return 'FAIL'               # not the subtrees the block names
            for nodes in block['subtrees'].values():
                nodes = bytes.fromhex(nodes)    # a subtree is its nodes' hashes, 32 bytes each
                if len(nodes) % 32:
                    return 'FAIL'
                listed.update(display(nodes[at:at + 32]) for at in range(0, len(nodes), 32))
    except (KeyError, TypeError, ValueError, AttributeError):
        return 'FAIL'
    return verdict([display(hash256(raw_from_extended(raw))) in listed for raw in fixtures])


def verify(directory):
    plan_bytes = (directory / 'plan.json').read_bytes()
    if digest(plan_bytes) != (directory / 'plan.sha256').read_text().strip():
        raise ValueError('frozen plan digest differs')
    plan = json.loads(plan_bytes)
    if plan['schema'] != 'tpnil-isi5-v010-repair-plan@1.0.0' or plan['lanePort'] != 8725 or plan['nackPort'] != 9300:
        raise ValueError('unexpected V010 plan contract')
    frozen = (directory / 'fixtures.json').read_bytes()
    if digest(frozen) != plan['fixturesSha256']:
        raise ValueError('submitted fixtures differ from the frozen plan')
    fixtures = [bytes.fromhex(item['efHex']) for item in json.loads(frozen)['fixtures']]
    if len(fixtures) != plan['fixtures'] or len({digest(raw) for raw in fixtures}) != len(fixtures):
        raise ValueError('the frozen set is not the declared number of distinct transactions')
    if digest((directory / 'profile.json').read_bytes()) != plan['profileSha256']:
        raise ValueError('profile differs from the frozen plan')
    for name in ('lane', 'repair'):
        if not re.search(r'^0 packets dropped by kernel$', (directory / f'capture-{name}.txt').read_text(), re.M):
            raise ValueError(f'the {name} capture did not report zero kernel drops')
        if (directory / f'{name}.pcap').stat().st_size > 32 * 1024 * 1024:
            raise ValueError(f'the {name} capture exceeds the declared 32 MiB evidence bound')
    edge = [str(ip_address(value)) for value in plan['deliveryEdgeAddresses']]
    edge6, endpoint6 = plan['deliveryEdgeIPv6'], plan['retransmissionEndpointIPv6']
    try:
        carried, broken = lane_transactions(directory / 'lane.pcap', [ip_address(value) for value in plan['laneReceiverAddresses']],
                                            plan['lanePort']), None
    except ValueError as error:
        # A capture with a hole is a missing observation; lane bytes that are
        # not whole transactions are a contradiction.
        carried, broken = [], 'BLOCKED' if str(error).startswith('TCP capture') else 'FAIL'
    window = json.loads((directory / 'loss-window.json').read_bytes())
    during = f"frame.time_epoch >= {window['applied']} && frame.time_epoch <= {window['lifted']}"
    repair = directory / 'repair.pcap'
    requests = datagrams(repair, f"{during} && ipv6.src == {edge6} && udp.dstport == {plan['nackPort']}")
    answers = datagrams(repair, f"{during} && ipv6.src == {endpoint6} && ipv6.dst == {edge6} && udp.srcport == {plan['nackPort']}")
    # What the endpoint sent the fabric again, and which of those frames carry
    # a transaction that was submitted while the loss was in force.
    again = datagrams(repair, f"{during} && ipv6.src == {endpoint6} && udp.dstport == {plan['fabricPort']}")
    impaired = fixtures[plan['losslessBefore']:len(fixtures) - plan['losslessAfter']]
    resent = [frame for frame in again if any(raw in frame for raw in impaired)]
    queue = directory / 'tc-impaired.json'
    rate, dropped = netem(json.loads(queue.read_bytes()) if queue.exists() else None)
    declared = plan['declaredLossPercent']
    listing = directory / 'mined.json'
    listings = json.loads(listing.read_bytes()) if listing.exists() else None

    assertions = {
        'v010LossApplied': loss_applied(rate, dropped, declared),
        'v010RepairOnTheFabric': repaired(requests, answers, resent),
        'v010EachDeliveredOnce': broken or once_each(carried, fixtures, edge),
        'v010AllMined': mined(fixtures, listings),
    }
    controls = {key: 'BLOCKED' for key in CONTROLS}
    if all(value == 'PASS' for value in assertions.values()):
        sender, first = carried[0]
        controls = {
            'oneTransactionMissing': once_each(carried[1:], fixtures, edge),
            'oneTransactionTwice': once_each(carried + [carried[0]], fixtures, edge),
            'oneByteChanged': once_each([(sender, bytes([first[0] ^ 1]) + first[1:])] + carried[1:], fixtures, edge),
            'otherLossRate': loss_applied(rate * 2, dropped, declared),
            'noLossApplied': loss_applied(rate, 0, declared),
            'noFixtureRetransmitted': repaired(requests, answers, []),
            'missingObservation': once_each([], fixtures, edge),
        }
    return {
        'claim': 'INFRASTRUCTURE_QUALIFICATION_ONLY',
        'assertion': 'ISI-5-V010 repair under declared loss on the joined path',
        'outcome': verdict([value == 'PASS' or (None if value == 'BLOCKED' else False) for value in assertions.values()]),
        'assertions': assertions,
        'planSha256': digest(plan_bytes),
        'laneCaptureSha256': digest((directory / 'lane.pcap').read_bytes()),
        'repairCaptureSha256': digest((directory / 'repair.pcap').read_bytes()),
        'fixtures': len(fixtures),
        'fixturesSha256': digest(frozen),
        'declaredLossPercent': plan['declaredLossPercent'],
        'lossPercentOnTheLink': rate,
        'packetsDroppedByTheLoss': dropped,
        'repairRequests': len(requests),
        'repairAnswers': len(answers),
        'framesSentAgain': len(again),
        'framesSentAgainWithAFixture': len(resent),
        'laneTransactions': len(carried),
        'laneSenders': sorted({sender for sender, _ in carried}),
        'controls': controls,
    }


if __name__ == '__main__':
    result = verify(Path(sys.argv[1]))
    print(json.dumps(result, indent=2, sort_keys=True))
    sys.exit(0 if result['outcome'] == 'PASS' and result['controls'] == CONTROLS else 1)
