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
fixtures=116
loss=5
export TPNIL_RPC_USER=tpnil TPNIL_RPC_PASSWORD=tpnil-regtest-only
export GOTOOLCHAIN=local GOWORK=off

[[ $(uname -s)/$(uname -m) == Linux/x86_64 ]]
[[ $(go version) == 'go version go1.27.3 linux/amd64' ]]
[[ ! -e $work && ! -e $evidence ]]
[[ -z $(sudo -n docker ps -aq) ]]
mkdir -p "$work" "$evidence"
work=$(cd "$work" && pwd)
evidence=$(cd "$evidence" && pwd)
status=PREPARATION

cleanup() {
  local code=$? ids
  trap - EXIT
  # The declared loss never outlives the run.
  if [[ -n ${veth:-} ]]; then sudo -n tc qdisc del dev "$veth" root 2>/dev/null || true; fi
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

gateway=$(ip -4 -o addr show docker0 | awk '{split($4, addr, "/"); print addr[1]}')
[[ -n $gateway ]]
asset=http://$gateway:8090
(cd "$work/multicast" && go build -trimpath -buildvcs=false -o "$work/fixture-tool" ./tpnil/cmd/fixture)
umask 077
"$work/fixture-tool" keygen -out "$work/fixture-key.json" >/dev/null
# One mature coinbase output per fixture, so no two spend the same one.
"$work/fixture-tool" fund -key "$work/fixture-key.json" -rpc "$rpc" -blocks "$((fixtures + 101))" | tail -1
"$work/fixture-tool" ef -key "$work/fixture-key.json" -rpc "$rpc" -asset "$asset" \
  -count "$fixtures" -out "$work/fixtures.json" | tail -1
umask 022
"$multicast/broadcaster/up.sh" fabric-only "$work"
python3 "$multicast/record-profile.py" "$evidence/profile.json" "$work"

container() {
  sudo -n docker ps -q --filter label=com.docker.compose.project=tpnil-fabric --filter "label=com.docker.compose.service=$1"
}
addresses() {
  sudo -n docker inspect -f '{{with index .NetworkSettings.Networks "tpnil-fabric"}}{{.IPAddress}} {{.GlobalIPv6Address}}{{end}}' "$(container "$1")"
}
receivers=$(addresses teranode-bridge)
edge=$(addresses shard-listener)
endpoint=$(addresses retry-endpoint)
interface=$(sudo -n docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' tpnil-fabric)
[[ $interface == brtpnil0 ]]
# The declared impairment point: the host side of the delivery edge's fabric
# link. What the host sends out of it is what the delivery edge receives.
edge_pid=$(sudo -n docker inspect -f '{{.State.Pid}}' "$(container shard-listener)")
peer=$(sudo -n nsenter --net="/proc/$edge_pid/ns/net" ip -o link show fabric0 | sed -n 's/.*@if\([0-9]*\):.*/\1/p')
[[ $peer =~ ^[0-9]+$ ]]
veth_found=$(ip -o link | awk -F': ' -v index_="$peer" '$1 == index_ {split($2, name, "@"); print name[1]}')
[[ -n $veth_found ]]

status=FREEZE_PLAN
python3 - "$work" "$evidence" "$multicast_commit" "$(git -C "$lab" rev-parse HEAD)" "$here" "$receivers" "$edge" "$endpoint" \
  "$interface" "$veth_found" "$fixtures" "$loss" <<'PY'
from datetime import datetime, timezone
from hashlib import sha256
from ipaddress import ip_address
from pathlib import Path
import json
import sys

work, evidence, toolchain, lab, method, receivers, edge, endpoint, interface, veth, count, loss = sys.argv[1:]
work, evidence, method = Path(work), Path(evidence), Path(method)


def addresses(text):
    found = []
    for value in text.split():
        try:
            found.append(ip_address(value))
        except ValueError:
            pass                        # a family the interface has no address of
    if not found:
        raise ValueError('address missing')
    return found


def six(text):
    found = [str(value) for value in addresses(text) if value.version == 6]
    if len(found) != 1:
        raise ValueError('expected one IPv6 address on the fabric')
    return found[0]


frozen = (work / 'fixtures.json').read_bytes()
fixtures = json.loads(frozen)
if fixtures['schema'] != 'tpnil-arcade-teranode-fixtures@1.0.0' or len(fixtures['fixtures']) != int(count):
    raise ValueError('unexpected fixture set')
profile_bytes = (evidence / 'profile.json').read_bytes()
arcade = json.loads(profile_bytes)['arcade']
if arcade['datahubDiscovery'] or arcade['p2pClientRunning'] or arcade['datahubURLs'] != ['http://arcade-bridge:9166']:
    raise ValueError('Broadcaster is not configured for the fabric-only path')
(evidence / 'fixtures.json').write_bytes(frozen)
plan = {
    'schema': 'tpnil-isi5-v010-repair-plan@1.0.0',
    'claim': 'INFRASTRUCTURE_QUALIFICATION_ONLY',
    'labRevision': lab,
    'multicastTestRevision': toolchain,
    'oracleSha256': sha256((method / 'verify.py').read_bytes()).hexdigest(),
    'frozenUtc': datetime.now(timezone.utc).isoformat(),
    'fixtures': int(count), 'fixturesSha256': sha256(frozen).hexdigest(), 'profileSha256': sha256(profile_bytes).hexdigest(),
    'losslessBefore': 8, 'losslessAfter': 8, 'declaredLossPercent': float(loss),
    'impairment': 'IPv6 UDP into the delivery edge, on the host side of its fabric link',
    'impairedInterface': veth,
    'laneReceiverAddresses': [str(value) for value in addresses(receivers)], 'lanePort': 8725,
    'deliveryEdgeAddresses': [str(value) for value in addresses(edge)], 'deliveryEdgeIPv6': six(edge),
    'retransmissionEndpointIPv6': six(endpoint), 'nackPort': 9300, 'fabricPort': 9001,
    'interface': interface, 'captureSeconds': 300,
}
plan_bytes = (json.dumps(plan, indent=2, sort_keys=True) + '\n').encode()
(evidence / 'plan.json').write_bytes(plan_bytes)
(evidence / 'plan.sha256').write_text(sha256(plan_bytes).hexdigest() + '\n')
PY
cat "$evidence/plan.sha256"
mine_to=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["address"])' "$work/fixture-key.json")

status=CAPTURE
lane_filter=$(python3 -c 'import json, sys
plan = json.load(open(sys.argv[1]))
print(" or ".join("dst host " + value for value in plan["laneReceiverAddresses"]))' "$evidence/plan.json")
edge6=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["deliveryEdgeIPv6"])' "$evidence/plan.json")
endpoint6=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["retransmissionEndpointIPv6"])' "$evidence/plan.json")
sudo -n timeout --signal=INT --kill-after=5s 300s tcpdump -i "$interface" -n -U -s 0 -Z "$(id -un)" \
  -w "$evidence/lane.pcap" "tcp dst port 8725 and ($lane_filter)" 2> "$evidence/capture-lane.txt" &
lane_capture=$!
# Repair on the fabric segment, upstream of the impairment: what the delivery
# edge asks the retransmission endpoint for, and everything the endpoint sends.
sudo -n timeout --signal=INT --kill-after=5s 300s tcpdump -i "$interface" -n -U -s 0 -Z "$(id -un)" \
  -w "$evidence/repair.pcap" \
  "ip6 and udp and ((src host $edge6 and dst port 9300) or src host $endpoint6)" \
  2> "$evidence/capture-repair.txt" &
repair_capture=$!
for name in lane repair; do
  for _ in {1..50}; do
    if grep -qs 'listening on' "$evidence/capture-$name.txt"; then break; fi
    sleep 0.2
  done
  grep -q 'listening on' "$evidence/capture-$name.txt"
done
kill -0 "$lane_capture"
kill -0 "$repair_capture"

submit() {
  python3 - "$evidence/fixtures.json" "$broadcaster" "$1" "$2" <<'PY'
import json
import sys
import time
import urllib.request

fixtures = json.load(open(sys.argv[1]))['fixtures'][int(sys.argv[3]):int(sys.argv[4])]
for fixture in fixtures:
    request = urllib.request.Request(sys.argv[2] + '/tx', bytes.fromhex(fixture['efHex']),
                                     {'Content-Type': 'application/octet-stream'})
    with urllib.request.urlopen(request, timeout=35) as response:
        if response.status // 100 != 2:
            raise RuntimeError(f'Broadcaster answered {response.status}')
    time.sleep(0.02)
print(len(fixtures))
PY
}

status=LOSSLESS_BEFORE
# The delivery edge sees a gap only when a later frame of the flow arrives, so
# the impaired transactions are framed by lossless ones.
submit 0 8
sleep 15

status=IMPAIRED
veth=$veth_found
sudo -n tc qdisc add dev "$veth" root handle 1: prio bands 3 priomap 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1
sudo -n tc qdisc add dev "$veth" parent 1:3 handle 30: netem loss "$loss%"
sudo -n tc filter add dev "$veth" parent 1: protocol ipv6 prio 1 u32 match ip6 protocol 17 0xff flowid 1:3
applied=$(date +%s.%N)
submit 8 "$((fixtures - 8))"
sleep 30
sudo -n tc -s -j qdisc show dev "$veth" > "$evidence/tc-impaired.json"
lifted=$(date +%s.%N)
sudo -n tc qdisc del dev "$veth" root
veth=
printf '{"applied": %s, "lifted": %s}\n' "$applied" "$lifted" > "$evidence/loss-window.json"

status=LOSSLESS_AFTER
submit "$((fixtures - 8))" "$fixtures"
sleep 20

status=MINE
# The processor's asset service lists what each block it mines holds.
python3 - "$evidence" "$rpc" "$asset/api/v1" "$mine_to" <<'PY'
from pathlib import Path
import base64
import json
import os
import sys
import time
import urllib.request

evidence, rpc, asset, mine_to = sys.argv[1:]
evidence = Path(evidence)
credentials = base64.b64encode(f"{os.environ['TPNIL_RPC_USER']}:{os.environ['TPNIL_RPC_PASSWORD']}".encode()).decode()
wanted = {item['txid'] for item in json.loads((evidence / 'fixtures.json').read_bytes())['fixtures']}


def call(method, params):
    request = urllib.request.Request(rpc, json.dumps({'jsonrpc': '1.0', 'id': 'v010', 'method': method, 'params': params}).encode(),
                                     {'Content-Type': 'application/json', 'Authorization': 'Basic ' + credentials})
    with urllib.request.urlopen(request, timeout=30) as response:
        answer = json.load(response)
    if answer.get('error'):
        raise RuntimeError(f'{method}: {answer["error"]}')
    return answer['result']


def get(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return json.load(response)


def raw(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return response.read()


# A subtree in its binary form is its nodes' hashes, 32 bytes each: the whole
# list, where the JSON form is a page of it.
listings, found = {}, set()
for _ in range(10):
    block = call('generatetoaddress', [1, mine_to])[0]
    for _ in range(30):
        try:
            listing = get(f'{asset}/block/{block}/json')
            subtrees = {name: raw(f'{asset}/subtree/{name}').hex() for name in listing['subtrees']}
            break
        except Exception:               # the asset service may not have indexed the block yet
            time.sleep(1)
    else:
        raise TimeoutError(f'block {block} is not in the asset service')
    listings[block] = {'block': listing, 'subtrees': subtrees}
    for nodes in subtrees.values():
        found.update(bytes.fromhex(nodes[at:at + 64])[::-1].hex() for at in range(0, len(nodes), 64))
    if wanted <= found:
        break
    time.sleep(5)
(evidence / 'mined.json').write_text(json.dumps(listings, sort_keys=True) + '\n')
print(len(wanted & found), 'of', len(wanted), 'mined in', len(listings), 'blocks')
PY

for capture in "$lane_capture" "$repair_capture"; do
  capture_status=0
  wait "$capture" || capture_status=$?
  [[ $capture_status == 124 ]]
done

status=REPLAY
python3 "$here/verify.py" "$evidence" | tee "$evidence/result.json"
python3 "$here/verify.py" "$evidence" | diff - "$evidence/result.json"
status=COMPLETE
