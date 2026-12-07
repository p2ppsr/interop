#!/usr/bin/env bash
# Run only on a fresh, disposable Linux/amd64 Docker host.
set -euo pipefail

here=$(cd -- "$(dirname -- "$0")" && pwd)
lab=$(git -C "$here" rev-parse --show-toplevel)
work=$1
evidence=$2
multicast_commit=4b150b526236b5ad2ad7e80e1c3efdb9ea67683b
rpc=http://127.0.0.1:9292
facade=http://127.0.0.1:19175
host_a=http://127.0.0.1:18281
host_b=http://127.0.0.1:18282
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
  {
    printf 'stage=%s\nexit=%s\nfinishedUtc=%s\n' "$status" "$code" "$(date -u +%FT%TZ)"
    if [[ $status != COMPLETE ]]; then
      # What the fabric and the submission services logged, for a failed attempt.
      mkdir -p "$evidence/logs"
      for project in tpnil-fabric tpnil-overlay; do
        for name in $(sudo -n docker ps -a --filter "label=com.docker.compose.project=$project" --format '{{.Names}}'); do
          sudo -n docker logs --timestamps "$name" 2>&1 | tail -c 1048576 > "$evidence/logs/$name.txt" || true
        done
      done
    fi
    for project in tpnil-overlay tpnil-fabric broadcaster teranode-quickstart; do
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
"$multicast/overlay/up.sh" "$work"
overlay_up=$(date +%s)

gateway=$(ip -4 -o addr show docker0 | awk '{split($4, addr, "/"); print addr[1]}')
[[ -n $gateway ]]
asset=http://$gateway:8090
topic=tm_tpnil_$(cat "$work/overlay-topic")
service=ls_tpnil_$(cat "$work/overlay-topic")
(cd "$work/multicast" && go build -trimpath -buildvcs=false -o "$work/fixture-tool" ./tpnil/cmd/fixture)
umask 077
"$work/fixture-tool" keygen -out "$work/fixture-key.json" >/dev/null
"$work/fixture-tool" fund -key "$work/fixture-key.json" -rpc "$rpc" -blocks 102 | tail -1
"$work/fixture-tool" ef -key "$work/fixture-key.json" -rpc "$rpc" -asset "$asset" \
  -count 1 -out "$work/fixture.json" | tail -1
umask 022

status=READY
# The processor bridge publishes nothing during its start-up grace, and drops
# what it is notified of meanwhile. The block that proves the fixture is mined
# after it, so its header crosses the fabric.
remaining=$((overlay_up + 60 - $(date +%s)))
if ((remaining > 0)); then sleep "$remaining"; fi

status=FIXTURE
# The object is a proven transaction: the processor accepts it, one block
# mines it, and the fixture tool builds its Atomic BEEF from the processor's
# own proof.
python3 - "$work" "$rpc" <<'PY'
from pathlib import Path
import base64
import json
import os
import sys
import time
import urllib.request

work, rpc = Path(sys.argv[1]), sys.argv[2]
credentials = base64.b64encode(f"{os.environ['TPNIL_RPC_USER']}:{os.environ['TPNIL_RPC_PASSWORD']}".encode()).decode()


def call(method, params):
    request = urllib.request.Request(rpc, json.dumps({'jsonrpc': '1.0', 'id': 'v011', 'method': method, 'params': params}).encode(),
                                     {'Content-Type': 'application/json', 'Authorization': 'Basic ' + credentials})
    with urllib.request.urlopen(request, timeout=30) as response:
        answer = json.load(response)
    if answer.get('error'):
        raise RuntimeError(f'{method}: {answer["error"]}')
    return answer['result']


fixture = json.loads((work / 'fixture.json').read_bytes())
if fixture['schema'] != 'tpnil-arcade-teranode-fixture@1.0.0':
    raise ValueError('unexpected single Extended Format fixture schema')
call('sendrawtransaction', [fixture['rawHex']])
for _ in range(30):
    if fixture['txid'] in call('getrawmempool', []):
        break
    time.sleep(1)
else:
    raise TimeoutError('the transaction did not reach the processor mempool')
call('generatetoaddress', [1, json.loads((work / 'fixture-key.json').read_bytes())['address']])
PY
txid=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["txid"])' "$work/fixture.json")
for _ in {1..30}; do
  if "$work/fixture-tool" beef -asset "$asset" -txid "$txid" -topic "$topic" -out "$work/beef.json" > "$work/beef.txt" 2>&1; then break; fi
  sleep 2
done
[[ -s $work/beef.json ]]
head -1 "$work/beef.txt"

address() {
  sudo -n docker inspect -f "{{with index .NetworkSettings.Networks \"$2\"}}{{.IPAddress}}{{end}}" \
    "$(sudo -n docker ps -q --filter "label=com.docker.compose.project=$3" --filter "label=com.docker.compose.service=$1")"
}
address6() {
  sudo -n docker inspect -f "{{with index .NetworkSettings.Networks \"$2\"}}{{.GlobalIPv6Address}}{{end}}" \
    "$(sudo -n docker ps -q --filter "label=com.docker.compose.project=$3" --filter "label=com.docker.compose.service=$1")"
}
bridge_name() {
  local name
  name=$(sudo -n docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' "$1")
  if [[ -z $name ]]; then name=br-$(sudo -n docker network inspect -f '{{.Id}}' "$1" | cut -c1-12); fi
  printf '%s\n' "$name"
}
overlay_net=tpnil-overlay_overlay
host_a_address=$(address overlay-host-a "$overlay_net" tpnil-overlay)
host_b_address=$(address overlay-host-b "$overlay_net" tpnil-overlay)
bridge_b_address=$(address overlay-bridge-b "$overlay_net" tpnil-overlay)
observer_address=$(sudo -n docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' "$overlay_net")
lane_receivers="$(address overlay-bridge-b tpnil-fabric tpnil-overlay) $(address6 overlay-bridge-b tpnil-fabric tpnil-overlay)"
edge="$(address shard-listener tpnil-fabric tpnil-fabric) $(address6 shard-listener tpnil-fabric tpnil-fabric)"
database_address=$(address mongo "$overlay_net" tpnil-overlay)
overlay_interface=$(bridge_name "$overlay_net")
fabric_interface=$(bridge_name tpnil-fabric)
ip -o link show "$overlay_interface" >/dev/null
[[ $fabric_interface == brtpnil0 ]]

status=FREEZE_PLAN
python3 - "$work" "$evidence" "$multicast_commit" "$(git -C "$lab" rev-parse HEAD)" "$here" "$topic" "$service" \
  "$host_a_address" "$host_b_address" "$bridge_b_address" "$observer_address" "$lane_receivers" "$edge" \
  "$overlay_interface" "$fabric_interface" "$database_address" <<'PY'
from datetime import datetime, timezone
from hashlib import sha256
from ipaddress import ip_address
from pathlib import Path
import json
import sys

(work, evidence, toolchain, lab, method, topic, service, host_a, host_b, bridge_b, observer, receivers, edge,
 overlay_interface, fabric_interface, database) = sys.argv[1:]
work, evidence, method = Path(work), Path(evidence), Path(method)


def addresses(text):
    found = []
    for value in text.split():
        try:
            found.append(str(ip_address(value)))
        except ValueError:
            pass                        # a family the interface has no address of
    if not found:
        raise ValueError('address missing')
    return found


fixture = json.loads((work / 'fixture.json').read_bytes())
beef = json.loads((work / 'beef.json').read_bytes())
if beef['schema'] != 'tpnil-beef-fixture@1.0.0' or beef['encoding'] != 'atomic' or beef['txid'] != fixture['txid'] or beef['topic'] != topic:
    raise ValueError('unexpected BEEF fixture')
payload = bytes.fromhex(beef['beefHex'])
if not payload:
    raise ValueError('fixture missing')
(evidence / 'fixture.beef').write_bytes(payload)
(evidence / 'fixture.ef').write_bytes(bytes.fromhex(fixture['efHex']))
plan = {
    'schema': 'tpnil-isi5-v011-overlay-plan@1.0.0',
    'claim': 'INFRASTRUCTURE_QUALIFICATION_ONLY',
    'labRevision': lab,
    'multicastTestRevision': toolchain,
    'oracleSha256': sha256((method / 'verify.py').read_bytes()).hexdigest(),
    'frozenUtc': datetime.now(timezone.utc).isoformat(),
    'fixtureBytes': len(payload), 'fixtureSha256': sha256(payload).hexdigest(), 'fixtureTxid': fixture['txid'],
    'topic': topic, 'lookupService': service,
    'hostAAddress': addresses(host_a)[0], 'hostBAddress': addresses(host_b)[0], 'hostPort': 8080,
    'receivingBridgeAddress': addresses(bridge_b)[0], 'observerAddress': addresses(observer)[0],
    'databaseAddress': addresses(database)[0], 'otherHostDatabase': 'host_a',
    'laneReceiverAddresses': addresses(receivers), 'deliveryEdgeAddresses': addresses(edge), 'lanePort': 9171,
    'hostInterface': overlay_interface, 'laneInterface': fabric_interface,
    'publisherGraceSeconds': 60, 'captureSeconds': 150, 'repeatSettleSeconds': 20,
}
plan_bytes = (json.dumps(plan, indent=2, sort_keys=True) + '\n').encode()
(evidence / 'plan.json').write_bytes(plan_bytes)
(evidence / 'plan.sha256').write_text(sha256(plan_bytes).hexdigest() + '\n')
PY
cat "$evidence/plan.sha256"
python3 "$multicast/record-environment.py" "$evidence/environment.json" >/dev/null

lookup() {
  curl -fsS --max-time 20 -H 'Content-Type: application/json' -o "$evidence/lookup-$2.json" \
    -d "{\"service\":\"$service\",\"query\":{\"outpoint\":\"$txid.0\"}}" "$1/lookup"
}
lookup "$host_a" a-before
lookup "$host_b" b-before

status=CAPTURE
lane_filter=$(python3 -c 'import json, sys
plan = json.load(open(sys.argv[1]))
print(" or ".join("dst host " + value for value in plan["laneReceiverAddresses"]))' "$evidence/plan.json")
sudo -n timeout --signal=INT --kill-after=5s 150s tcpdump -i "$fabric_interface" -n -U -s 0 -Z "$(id -un)" \
  -w "$evidence/lane.pcap" "tcp dst port 9171 and ($lane_filter)" 2> "$evidence/capture-lane.txt" &
lane_capture=$!
# Everything the receiving host exchanges, in any protocol, its database
# included.
sudo -n timeout --signal=INT --kill-after=5s 150s tcpdump -i "$overlay_interface" -n -U -s 0 -Z "$(id -un)" \
  -w "$evidence/host.pcap" "host $host_b_address" 2> "$evidence/capture-host.txt" &
host_capture=$!
for name in lane host; do
  for _ in {1..50}; do
    if grep -qs 'listening on' "$evidence/capture-$name.txt"; then break; fi
    sleep 0.2
  done
  grep -q 'listening on' "$evidence/capture-$name.txt"
done
kill -0 "$lane_capture"
kill -0 "$host_capture"

status=SUBMIT
submit() {
  curl -fsS --max-time 35 -o "$evidence/$1-response.json" -w '%{http_code}\n' \
    -H 'Content-Type: application/octet-stream' -H "X-Topics: [\"$topic\"]" \
    --data-binary @"$evidence/fixture.beef" "$facade/submit" > "$evidence/$1-http.txt"
  grep -Eq '^2[0-9]{2}$' "$evidence/$1-http.txt"
}
submit submit

status=LOOKUP
# Both hosts answer the same lookup once the object has crossed the plane.
for _ in {1..30}; do
  lookup "$host_b" b-after
  if python3 -c 'import json, sys; sys.exit(0 if json.load(open(sys.argv[1])).get("outputs") else 1)' "$evidence/lookup-b-after.json"; then break; fi
  sleep 1
done
lookup "$host_a" a-after

status=REPEAT
# The lane must have carried the object once before this moment; what the
# fabric does with the repeat is reported, not judged.
date +%s.%N > "$evidence/repeat-time.txt"
submit repeat
sleep 20
lookup "$host_a" a-repeat
lookup "$host_b" b-repeat

for capture in "$lane_capture" "$host_capture"; do
  capture_status=0
  wait "$capture" || capture_status=$?
  [[ $capture_status == 124 ]]
done

status=REPLAY
python3 "$here/verify.py" "$evidence" | tee "$evidence/result.json"
python3 "$here/verify.py" "$evidence" | diff - "$evidence/result.json"
status=COMPLETE
