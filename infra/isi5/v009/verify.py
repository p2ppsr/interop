#!/usr/bin/env python3
"""Replay the independent ISI-5 V009 observation, and V008's mined-bytes predicate, using tshark."""

import gzip
import hashlib
import zlib
import json
from ipaddress import ip_address
from pathlib import Path
import re
import subprocess
import sys

ACCEPTED = {'ACCEPTED_BY_NETWORK', 'SEEN_ON_NETWORK', 'SEEN_MULTIPLE_NODES', 'MINED'}
CONTROLS = {'oneByteChangedObject': 'FAIL', 'oneByteChangedProof': 'FAIL',
            'oneByteChangedTransaction': 'FAIL', 'directProcessorFetch': 'FAIL',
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


def merkle_root(path, txid):
    """The root a BRC-74 merkle path computes for txid, in display order."""
    reader = Reader(path)
    reader.varint()                         # block height
    height = reader.take(1)[0]
    levels = []
    for _ in range(height):
        leaves = {}
        for _ in range(reader.varint()):
            offset = reader.varint()
            flags = reader.take(1)[0]
            leaves[offset] = None if flags & 1 else reader.take(32)
        levels.append(leaves)
    if not reader.done():
        raise ValueError('merkle path has bytes after its last level')
    working = bytes.fromhex(txid)[::-1]
    found = [offset for offset, leaf in (levels[0] if levels else {}).items() if leaf == working]
    if len(found) != 1:
        raise ValueError('merkle path does not hold the transaction exactly once')
    index = found[0]
    for leaves in levels:
        if index ^ 1 not in leaves:
            raise ValueError('merkle path lacks a sibling')
        sibling = leaves[index ^ 1]
        if sibling is None:
            sibling = working
        working = hash256(sibling + working if index & 1 else working + sibling)
        index >>= 1
    return display(working)


def streams(pcap, client, server=None, port=None):
    """Each TCP connection of client's, reassembled in both directions: what
    client sent ('request') and what came back ('response'). With server and
    port, only client's connections to that port of that server."""
    family = 'ip' if client.version == 4 else 'ipv6'
    scope = f'tcp.len > 0 && {family}.addr == {client}'
    if server is not None:
        scope += f' && {family}.addr == {server} && tcp.port == {port}'
    fields = ('tcp.stream', f'{family}.src', f'{family}.dst', 'tcp.dstport', 'tcp.seq_raw', 'tcp.len', 'tcp.payload')
    command = ['tshark', '-n', '-r', str(pcap), '-Y', scope, '-T', 'fields']
    for field in fields:
        command.extend(['-e', field])
    capture = subprocess.run(command, check=True, capture_output=True, text=True, timeout=120)
    flows = {}
    for line in capture.stdout.splitlines():
        stream, source, destination, to_port, seq, size, raw = line.split('\t')
        chunk = bytes.fromhex(raw.replace(':', ''))
        if len(chunk) != int(size):
            raise ValueError('TCP payload length does not match the capture')
        sent = ip_address(source) == client and (port is None or int(to_port) == port)
        flow = flows.setdefault(int(stream), {})
        if sent:
            flow.setdefault('peer', f'{destination}:{to_port}')
        flow.setdefault('request' if sent else 'response', []).append((int(seq), chunk))

    assembled = {}
    for stream, sides in flows.items():
        assembled[stream] = {'peer': sides.pop('peer', None)}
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


def exchanges(pcap, client, server, port):
    """Every HTTP exchange from client to the server's port in the capture.

    An exchange the capture holds whole has its status and body. A request
    whose response the capture does not hold whole, because the capture ended
    or began inside it, is kept with status None: it was asked, and what came
    back was not observed. The second value counts connections the capture
    joined after their first request, which are not read at all."""
    result, skipped = [], 0
    for stream, sides in sorted(streams(pcap, client, server, port).items()):
        request, response = sides.get('request', b''), sides.get('response', b'')
        if not re.match(rb'[A-Z]+ \S+ HTTP/1\.[01]\r\n', request):
            skipped += 1
            continue
        asked, at = [], 0
        while at < len(request):
            try:
                line, headers, at = head(request, at)
                _, at = body(request, at, headers)
            except ValueError:
                break                       # the capture ended inside this request
            method, uri, _ = line.split(' ', 2)
            asked.append((method, uri))
        at, whole = 0, True
        for method, uri in asked:
            status, payload = None, b''
            if whole:
                try:
                    line, headers, after = head(response, at)
                    status = int(line.split(' ', 2)[1])
                    while 100 <= status < 200:      # an interim response precedes the real one
                        line, headers, after = head(response, after)
                        status = int(line.split(' ', 2)[1])
                    if method != 'HEAD' and status >= 200 and status not in (204, 304):
                        payload, after = body(response, after, headers, to_end=True)
                    if headers.get('content-encoding', '').lower() == 'gzip':
                        payload = gzip.decompress(payload)
                    at = after
                except (ValueError, IndexError, OSError, EOFError, zlib.error):
                    status, payload, whole = None, b'', False
            result.append({'stream': stream, 'method': method, 'uri': uri, 'status': status, 'body': payload})
        if whole and at != len(response):
            raise ValueError('a connection in the capture has bytes after its last response')
    return result, skipped


def samples(text, name):
    """The values of a metric's samples in a Prometheus text scrape."""
    pattern = re.compile(re.escape(name) + r'(?:\{[^}]*\})?[ \t]+(\S+)')
    return [float(match.group(1)) for match in map(pattern.match, text.splitlines()) if match]


def quiet(before, after):
    """True when Merkle Service counted no libp2p announcement between two
    scrapes of one process, False when it counted any, None when the scrapes
    do not show that. A counter with labels has no sample before its first
    increment, so its absence in a scrape that holds Merkle Service's own
    metrics reads as zero."""
    if before is None or after is None:
        return None
    for text in (before, after):
        if not re.search(r'^merkle_', text, re.M):
            return None
    started = [samples(text, 'process_start_time_seconds') for text in (before, after)]
    if not started[0] or started[0] != started[1]:
        return None                         # not one process: its counters may have restarted
    counts = [sum(samples(text, 'merkle_p2p_announcements_total')) for text in (before, after)]
    return counts[0] == counts[1]


def requests(pcap, client, apart):
    """Every HTTP request line client sent to anything but `apart`, read from
    all of its connections. A connection the capture joined midway is read
    from its first whole request line on: the capture starts before the block
    exists, so a request cut off at its start cannot name it."""
    pattern = re.compile(rb'(?:^|\r\n)([A-Z]+) (\S+) HTTP/1\.[01]\r\n')
    found = []
    for stream, sides in sorted(streams(pcap, client).items()):
        if sides.get('peer') == apart:
            continue
        for method, uri in pattern.findall(sides.get('request', b'')):
            found.append({'peer': sides.get('peer'), 'method': method.decode('latin-1'), 'uri': uri.decode('latin-1')})
    return found


def verdict(checks):
    """FAIL for an observed contradiction, BLOCKED for a missing observation, else PASS."""
    if any(item is False for item in checks):
        return 'FAIL'
    return 'BLOCKED' if any(item is None for item in checks) else 'PASS'


def mined_bytes(fixture, txid, mined, listing=None):
    """ISI-5 V008: the mined transaction is the fixture's own, and the
    processor lists it in the subtree and the subtree in the block."""
    raw = raw_from_extended(fixture)
    listed = None
    if listing is not None:
        block, subtree, where = listing
        try:
            listed = (where['subtree'] in block['subtrees']
                      and any(node.get('txid') == txid for node in subtree['data']['Nodes']))
        except (KeyError, TypeError, AttributeError):
            listed = False
    return verdict([display(hash256(raw)) == txid, None if mined is None else mined == raw, listed])


def objects(fetched, processor, required):
    """ISI-5 V009: what Merkle Service fetched equals the processor's bytes."""
    seen = {name: None for name in required}    # None: never asked for
    checks = []
    for item in fetched:
        if item['method'] != 'GET' or item['status'] is None:
            continue
        for name, suffix in required.items():
            if item['uri'].split('?')[0].endswith(suffix):
                # Asked for and refused is a contradiction, unless served later.
                seen[name] = seen[name] or item['status'] == 200
        if item['status'] == 200:
            checks.append(item['uri'] in processor and processor[item['uri']] == item['body'])
    return verdict(checks + list(seen.values()))


def bypasses(elsewhere, names):
    """Requests that name the mined block or its subtree, on any route."""
    return [item for item in elsewhere if any(name in item['uri'] for name in names)]


def fabric_only(silent, elsewhere, names):
    """ISI-5 V009: Merkle Service heard nothing over libp2p, and asked nothing
    but the proof bridge for the mined block or its subtree."""
    if elsewhere is None or not names:
        return 'BLOCKED'
    return verdict([silent, not bypasses(elsewhere, names)])


def proof(answer, txid, block, header):
    """ISI-5 V009: Broadcaster's proof reproduces the processor's header root."""
    if answer is None or header is None:
        return 'BLOCKED'
    try:
        root = merkle_root(bytes.fromhex(answer.get('merklePath', '')), txid)
    except (ValueError, TypeError, AttributeError, IndexError):
        return 'FAIL'
    return verdict([answer.get('txStatus') == 'MINED', answer.get('blockHash') == block, len(header) == 80,
                    display(hash256(header)) == block, display(header[36:68]) == root])


def optional(path, parse=lambda raw: raw):
    return parse(path.read_bytes()) if path.exists() else None


def flip(raw, at=0):
    return raw[:at] + bytes([raw[at] ^ 1]) + raw[at + 1:]


def verify(directory):
    plan_bytes = (directory / 'plan.json').read_bytes()
    if digest(plan_bytes) != (directory / 'plan.sha256').read_text().strip():
        raise ValueError('frozen plan digest differs')
    plan = json.loads(plan_bytes)
    if plan['schema'] != 'tpnil-isi5-v009-proof-plan@1.0.0' or plan['retrievalPort'] != 9165:
        raise ValueError('unexpected V009 plan contract')
    fixture = (directory / 'fixture.ef').read_bytes()
    if not fixture or len(fixture) != plan['fixtureBytes'] or digest(fixture) != plan['fixtureSha256']:
        raise ValueError('submitted fixture differs from the frozen plan')
    if digest((directory / 'profile.json').read_bytes()) != plan['profileSha256']:
        raise ValueError('profile differs from the frozen plan')
    if not re.search(r'^0 packets dropped by kernel$', (directory / 'capture.txt').read_text(), re.M):
        raise ValueError('capture did not report zero kernel drops')
    pcap = directory / 'merkle-service.pcap'
    if pcap.stat().st_size > 32 * 1024 * 1024:
        raise ValueError('capture exceeds the declared 32 MiB evidence bound')
    txid = plan['fixtureTxid']

    mined = optional(directory / 'mined.json', json.loads)
    block = mined['block'] if mined else None
    subtree = mined['subtree'] if mined else None
    listing = None
    if mined and (directory / 'block.json').exists() and (directory / 'subtree.json').exists():
        listing = (json.loads((directory / 'block.json').read_bytes()),
                   json.loads((directory / 'subtree.json').read_bytes()), mined)
    mined_tx = optional(directory / 'mined-tx.bin')
    header = optional(directory / 'header.bin')
    answer = optional(directory / 'broadcaster-tx.json', json.loads)
    merkle = ip_address(plan['merkleServiceAddress'])
    bridge = ip_address(plan['proofBridgeAddress'])
    fetched, skipped = exchanges(pcap, merkle, bridge, plan['retrievalPort'])
    elsewhere = requests(pcap, merkle, f"{bridge}:{plan['retrievalPort']}")
    index = optional(directory / 'processor' / 'index.json', json.loads) or {}
    processor = {uri: (directory / 'processor' / entry['file']).read_bytes()
                 for uri, entry in index.items() if entry['status'] == 200}
    required = {'subtree': f'/subtree/{subtree}', 'block': f'/block/{block}'} if mined else {'mined': '/'}
    names = [block, subtree] if mined else []
    silent = quiet(optional(directory / 'merkle-before.txt', bytes.decode),
                   optional(directory / 'merkle-after.txt', bytes.decode))

    assertions = {
        'v008MinedBytes': mined_bytes(fixture, txid, mined_tx, listing),
        'v009ObjectsFromFabric': objects(fetched, processor, required),
        'v009ProofRoot': proof(answer, txid, block, header),
        'v009FabricOnly': fabric_only(silent, elsewhere, names),
    }
    controls = {key: 'BLOCKED' for key in CONTROLS}
    if all(value == 'PASS' for value in assertions.values()):
        first = next(item for item in fetched if item['method'] == 'GET' and item['status'] == 200
                     and item['uri'].split('?')[0].endswith(required['block']))
        changed = [dict(item, body=flip(item['body'])) if item is first else item for item in fetched]
        path = bytes.fromhex(answer['merklePath'])
        controls = {
            'oneByteChangedObject': objects(changed, processor, required),
            'oneByteChangedProof': proof(dict(answer, merklePath=flip(path, len(path) - 1).hex()), txid, block, header),
            'oneByteChangedTransaction': mined_bytes(fixture, txid, flip(mined_tx), listing),
            'directProcessorFetch': fabric_only(
                silent, elsewhere + [{'peer': 'control', 'method': 'GET', 'uri': f'/api/v1/block/{block}/json'}], names),
            'missingObservation': objects([], processor, required),
        }
    return {
        'claim': 'INFRASTRUCTURE_QUALIFICATION_ONLY',
        'assertion': 'ISI-5-V009 processor objects and proof through the fabric, with ISI-5-V008 mined bytes',
        'outcome': verdict([value == 'PASS' or (None if value == 'BLOCKED' else False) for value in assertions.values()]),
        'assertions': assertions,
        'planSha256': digest(plan_bytes),
        'captureSha256': digest(pcap.read_bytes()),
        'fixtureBytes': len(fixture),
        'fixtureSha256': digest(fixture),
        'block': block,
        'subtree': subtree,
        'fetched': [{'uri': item['uri'], 'status': item['status'], 'bytes': len(item['body']),
                     'sha256': digest(item['body']),
                     'processorStatus': index.get(item['uri'], {}).get('status')} for item in fetched],
        'requestsElsewhere': {
            'requests': len(elsewhere),
            'peers': sorted({item['peer'] for item in elsewhere if item['peer']}),
            'forMinedObjects': bypasses(elsewhere, names),
        },
        'proofBridgeConnectionsJoinedMidway': skipped,
        'controls': controls,
    }


if __name__ == '__main__':
    result = verify(Path(sys.argv[1]))
    print(json.dumps(result, indent=2, sort_keys=True))
    sys.exit(0 if result['outcome'] == 'PASS' and result['controls'] == CONTROLS else 1)
