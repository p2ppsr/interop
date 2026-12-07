#!/usr/bin/env bash
# Run only on a fresh, disposable Linux/amd64 Docker host.
set -euo pipefail

here=$(cd -- "$(dirname -- "$0")" && pwd)
lab=$(git -C "$here" rev-parse --show-toplevel)
work=$1
evidence=$2
multicast_commit=4b150b526236b5ad2ad7e80e1c3efdb9ea67683b
rpc=http://127.0.0.1:9292
broadcaster=http://127.0.0.1:8080
merkle_metrics=http://127.0.0.1:19187/metrics
network=broadcaster_bsv-broadcaster-net
export TPNIL_RPC_USER=tpnil TPNIL_RPC_PASSWORD=tpnil-regtest-only
export GOTOOLCHAIN=local GOWORK=off

[[ $(uname -s)/$(uname -m) == Linux/x86_64 ]]
[[ $(go version) == 'go version go1.27.3 linux/amd64' ]]
[[ ! -e $work && ! -e $evidence ]]
[[ -z $(sudo -n docker ps -aq) ]]
mkdir -p "$work" "$evidence/processor"
work=$(cd "$work" && pwd)
evidence=$(cd "$evidence" && pwd)
status=PREPARATION

cleanup() {
  local code=$? ids
  trap - EXIT
  {
    printf 'stage=%s\nexit=%s\nfinishedUtc=%s\n' "$status" "$code" "$(date -u +%FT%TZ)"
    if [[ $status != COMPLETE ]]; then
      # What the fabric and the submission services logged, for a failed attempt.
      mkdir -p "$evidence/logs"
      for project in tpnil-fabric broadcaster; do
        for name in $(sudo -n docker ps -a --filter "label=com.docker.compose.project=$project" --format '{{.Names}}'); do
          sudo -n docker logs --timestamps "$name" 2>&1 | tail -c 1048576 > "$evidence/logs/$name.txt" || true
        done
      done
    fi
    for project in tpnil-fabric broadcaster teranode-quickstart; do
      ids=$(sudo -n docker ps -aq --filter "label=com.docker.compose.project=$project") || code=1
      if [[ -n $ids ]]; then
        mapfile -t containers <<< "$ids"
        sudo -n docker rm -fv "${containers[@]}" || code=1
      fi
    done
    printf 'remaining=%s\n' "$(sudo -n docker ps -aq | wc -l | tr -d ' ')"
    [[ -z $(sudo -n docker ps -aq) ]] || code=1
  } > "$evidence/cleanup.txt" 2>&1
  exit "$code"
}
trap cleanup EXIT

{
  printf 'runner=%s\nrun=%s\nattempt=%s\n' "${RUNNER_NAME:-local}" "${GITHUB_RUN_ID:-local}" "${GITHUB_RUN_ATTEMPT:-1}"
  uname -smr
  go version
  tcpdump --version
  tshark --version
  sudo -n docker version --format '{{.Server.Version}} {{.Server.Arch}}'
  sudo -n docker compose version
} > "$evidence/environment.txt"

docker_api=$(sudo -n docker version --format '{{.Server.APIVersion}}')
if [[ $(printf '%s\n' 1.49 "$docker_api" | sort -V | head -1) != 1.49 ]]; then
  printf 'The pinned fabric requires Docker Engine 28.1 or later (API 1.49)\n' >&2
  exit 1
fi

git init -q "$work/multicast"
git -C "$work/multicast" fetch -q --depth=1 https://github.com/lightwebinc/multicast-test.git "$multicast_commit"
git -C "$work/multicast" checkout -q --detach FETCH_HEAD
[[ $(git -C "$work/multicast" rev-parse HEAD) == "$multicast_commit" ]]
multicast=$work/multicast/tpnil/joined
"$multicast/processor/up.sh" "$work"
"$multicast/broadcaster/up.sh" standing "$work"
"$multicast/fabric/up.sh" "$work"
fabric_up=$(date +%s)

gateway=$(ip -4 -o addr show docker0 | awk '{split($4, addr, "/"); print addr[1]}')
[[ -n $gateway ]]
asset=http://$gateway:8090
(cd "$work/multicast" && go build -trimpath -buildvcs=false -o "$work/fixture-tool" ./tpnil/cmd/fixture)
umask 077
"$work/fixture-tool" keygen -out "$work/fixture-key.json" >/dev/null
"$work/fixture-tool" fund -key "$work/fixture-key.json" -rpc "$rpc" -blocks 102 | tail -1
"$work/fixture-tool" ef -key "$work/fixture-key.json" -rpc "$rpc" -asset "$asset" \
  -count 1 -out "$work/fixture.json" | tail -1
umask 022
"$multicast/broadcaster/up.sh" fabric-only "$work"
python3 "$multicast/record-profile.py" "$evidence/profile.json" "$work"

proof_bridge=$(sudo -n docker ps -q --filter label=com.docker.compose.project=tpnil-fabric \
  --filter label=com.docker.compose.service=arcade-bridge)
[[ $proof_bridge =~ ^[0-9a-f]+$ ]]
address=$(sudo -n docker inspect -f "{{with index .NetworkSettings.Networks \"$network\"}}{{.IPAddress}}{{end}}" "$proof_bridge")
merkle_service=$(sudo -n docker ps -q --filter label=com.docker.compose.project=broadcaster \
  --filter label=com.docker.compose.service=merkle-service)
[[ $merkle_service =~ ^[0-9a-f]+$ ]]
merkle=$(sudo -n docker inspect -f "{{with index .NetworkSettings.Networks \"$network\"}}{{.IPAddress}}{{end}}" "$merkle_service")
interface=$(sudo -n docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' "$network")
if [[ -z $interface ]]; then
  interface=br-$(sudo -n docker network inspect -f '{{.Id}}' "$network" | cut -c1-12)
fi
ip -o link show "$interface" >/dev/null

status=FREEZE_PLAN
python3 - "$work" "$evidence" "$multicast_commit" "$(git -C "$lab" rev-parse HEAD)" "$address" "$interface" "$here" \
  "$merkle" <<'PY'
from datetime import datetime, timezone
from hashlib import sha256
from ipaddress import ip_address
from pathlib import Path
import json
import sys

work, evidence, toolchain, lab, address, interface, method, merkle = sys.argv[1:]
work, evidence, method = Path(work), Path(evidence), Path(method)
fixture = json.loads((work / 'fixture.json').read_bytes())
if fixture['schema'] != 'tpnil-arcade-teranode-fixture@1.0.0':
    raise ValueError('unexpected single Extended Format fixture schema')
payload = bytes.fromhex(fixture['efHex'])
profile_bytes = (evidence / 'profile.json').read_bytes()
profile = json.loads(profile_bytes)
arcade = profile['arcade']
if arcade['datahubDiscovery'] or arcade['p2pClientRunning'] or arcade['datahubURLs'] != ['http://arcade-bridge:9166']:
    raise ValueError('Broadcaster is not configured for the fabric-only path')
if not payload:
    raise ValueError('fixture missing')
(evidence / 'fixture.ef').write_bytes(payload)
plan = {
    'schema': 'tpnil-isi5-v009-proof-plan@1.0.0',
    'claim': 'INFRASTRUCTURE_QUALIFICATION_ONLY',
    'labRevision': lab,
    'multicastTestRevision': toolchain,
    'oracleSha256': sha256((method / 'verify.py').read_bytes()).hexdigest(),
    'frozenUtc': datetime.now(timezone.utc).isoformat(),
    'fixtureBytes': len(payload), 'fixtureSha256': sha256(payload).hexdigest(),
    'fixtureTxid': fixture['txid'], 'profileSha256': sha256(profile_bytes).hexdigest(),
    'merkleServiceAddress': str(ip_address(merkle)), 'interface': interface,
    'proofBridgeAddress': str(ip_address(address)), 'retrievalPort': 9165,
    'publisherGraceSeconds': 60, 'captureSeconds': 300,
}
plan_bytes = (json.dumps(plan, indent=2, sort_keys=True) + '\n').encode()
(evidence / 'plan.json').write_bytes(plan_bytes)
(evidence / 'plan.sha256').write_text(sha256(plan_bytes).hexdigest() + '\n')
PY
cat "$evidence/plan.sha256"
txid=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["fixtureTxid"])' "$evidence/plan.json")
mine_to=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["address"])' "$work/fixture-key.json")

status=READY
# The processor bridge publishes nothing during its start-up grace, and drops
# what it is notified of meanwhile. A block mined inside it never crosses the
# fabric, so the run waits it out before it submits.
remaining=$((fabric_up + 60 - $(date +%s)))
if ((remaining > 0)); then sleep "$remaining"; fi

status=CAPTURE
# Everything Merkle Service exchanges over TCP, with anyone, apart from its
# database and its message broker: the proof bridge's retrieval plane, and any
# other source it might take the block from.
sudo -n timeout --signal=INT --kill-after=5s 300s tcpdump -i "$interface" -n -U -s 0 -Z "$(id -un)" \
  -w "$evidence/merkle-service.pcap" \
  "tcp and host $merkle and not (port 5432 or port 9092)" 2> "$evidence/capture.txt" &
capture=$!
for _ in {1..50}; do
  if grep -qs 'listening on' "$evidence/capture.txt"; then break; fi
  kill -0 "$capture"
  sleep 0.2
done
grep -q 'listening on' "$evidence/capture.txt"
curl -fsS --max-time 10 -o "$evidence/merkle-before.txt" "$merkle_metrics"

status=SUBMIT
curl -fsS --max-time 35 -o "$evidence/submit-response.json" -w '%{http_code}\n' \
  -H 'Content-Type: application/octet-stream' --data-binary @"$evidence/fixture.ef" \
  "$broadcaster/tx" > "$evidence/submit-http.txt"
grep -Eq '^2[0-9]{2}$' "$evidence/submit-http.txt"

status=MINE
# The processor's own interfaces decide where the transaction was mined: its
# RPC service mines, and its asset service lists each block's subtrees and
# each subtree's transactions.
python3 - "$evidence" "$rpc" "$asset/api/v1" "$broadcaster" "$txid" "$mine_to" <<'PY'
from pathlib import Path
import base64
import json
import os
import sys
import time
import urllib.request

evidence, rpc, asset, broadcaster, txid, mine_to = sys.argv[1:]
evidence = Path(evidence)
credentials = base64.b64encode(f"{os.environ['TPNIL_RPC_USER']}:{os.environ['TPNIL_RPC_PASSWORD']}".encode()).decode()


def call(method, params):
    request = urllib.request.Request(rpc, json.dumps({'jsonrpc': '1.0', 'id': 'v009', 'method': method, 'params': params}).encode(),
                                     {'Content-Type': 'application/json', 'Authorization': 'Basic ' + credentials})
    with urllib.request.urlopen(request, timeout=30) as response:
        answer = json.load(response)
    if answer.get('error'):
        raise RuntimeError(f'{method}: {answer["error"]}')
    return answer['result']


def get(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return response.read()


def wait(seconds, what, probe):
    deadline = time.monotonic() + seconds
    last = None
    while time.monotonic() < deadline:
        try:
            value = probe()
            if value is not None:
                return value
        except Exception as error:      # the service may not have caught up yet
            last = error
        time.sleep(1)
    raise TimeoutError(f'{what}: {last}')


accepted = {'ACCEPTED_BY_NETWORK', 'SEEN_ON_NETWORK', 'SEEN_MULTIPLE_NODES', 'MINED'}
# The waits below add up to less than the capture window. The last one is
# also shorter than the two minutes after which Broadcaster's watchdog would
# have the block reprocessed from the processor.
wait(60, 'Broadcaster did not accept the transaction',
     lambda: json.loads(get(f'{broadcaster}/tx/{txid}')).get('txStatus') in accepted or None)
wait(30, 'the transaction did not reach the processor mempool',
     lambda: txid in call('getrawmempool', []) or None)


def holding(block):
    listing = get(f'{asset}/block/{block}/json')
    for subtree in json.loads(listing)['subtrees']:
        nodes = get(f'{asset}/subtree/{subtree}/json')
        if any(node.get('txid') == txid for node in json.loads(nodes)['data']['Nodes']):
            return subtree, listing, nodes
    return ''


for _ in range(3):
    block = call('generatetoaddress', [1, mine_to])[0]
    found = wait(30, f'block {block} is not in the asset service', lambda: holding(block))
    if found:
        subtree, listing, nodes = found
        (evidence / 'block.json').write_bytes(listing)
        (evidence / 'subtree.json').write_bytes(nodes)
        (evidence / 'mined.json').write_text(json.dumps({'block': block, 'subtree': subtree}, sort_keys=True) + '\n')
        break
else:
    raise RuntimeError('the transaction is in none of three mined blocks')

(evidence / 'mined-tx.bin').write_bytes(bytes.fromhex(call('getrawtransaction', [txid, 0])))
(evidence / 'header.bin').write_bytes(bytes.fromhex(call('getblockheader', [block, False])))


def proven():
    raw = get(f'{broadcaster}/tx/{txid}')
    answer = json.loads(raw)
    return raw if answer.get('txStatus') == 'MINED' and answer.get('merklePath') else None


(evidence / 'broadcaster-tx.json').write_bytes(wait(90, 'Broadcaster did not return a mined proof', proven))
PY
curl -fsS --max-time 10 -o "$evidence/merkle-after.txt" "$merkle_metrics"

capture_status=0
wait "$capture" || capture_status=$?
[[ $capture_status == 124 ]]

status=PROCESSOR_OBJECTS
# For each route Merkle Service asked the proof bridge for, the processor's
# own answer on the same route, whatever the proof bridge answered.
python3 -B - "$evidence" "$asset" "$here" <<'PY'
from ipaddress import ip_address
from pathlib import Path
import json
import sys
import urllib.error
import urllib.request

evidence, asset, method = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
sys.path.insert(0, method)
import verify

plan = json.loads((evidence / 'plan.json').read_bytes())
fetched, _ = verify.exchanges(evidence / 'merkle-service.pcap', ip_address(plan['merkleServiceAddress']),
                              ip_address(plan['proofBridgeAddress']), plan['retrievalPort'])
index = {}
for item in fetched:
    if item['method'] != 'GET' or item['uri'] in index:
        continue
    name = f'{len(index):03d}.bin'
    try:
        with urllib.request.urlopen(asset + item['uri'], timeout=30) as response:
            status, answer = response.status, response.read()
    except urllib.error.HTTPError as error:
        status, answer = error.code, error.read()
    (evidence / 'processor' / name).write_bytes(answer)
    index[item['uri']] = {'file': name, 'status': status}
(evidence / 'processor' / 'index.json').write_text(json.dumps(index, indent=2, sort_keys=True) + '\n')
PY

status=REPLAY
python3 "$here/verify.py" "$evidence" | tee "$evidence/result.json"
python3 "$here/verify.py" "$evidence" | diff - "$evidence/result.json"
status=COMPLETE
