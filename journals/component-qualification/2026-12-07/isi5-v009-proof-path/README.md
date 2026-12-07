# ISI-5 V009 proof-path observation, contributor-operated

Claim: `INFRASTRUCTURE_QUALIFICATION_ONLY`. Lightweb Inc., the contributor of
ISI-5, ran `infra/isi5/v009/run.sh` twice on one Linux/amd64 host of its own,
at laboratory revision `96e73498a3dcb7408dcd39a98cae2e87ac4ac1fc`. These are
not the laboratory's independent observations; the
[V009 workflow](../../../../.github/workflows/isi5-v009-qualification.yml)
exists to make those. Each repetition started the ITCVE-2 processor,
Broadcaster and fabric from the pinned `lightwebinc/multicast-test` revision
`4b150b526236b5ad2ad7e80e1c3efdb9ea67683b`, on a host cleared of containers
and volumes, with Docker Engine 29.10.1, Go 1.27.3 and TShark 4.4.19.

| Repetition | Result | Observed data |
| --- | --- | --- |
| [1](repetition-1/result.json) | PASS | 231-byte fixture `a5f1725ad9283294a6584ea1932cbb6bf951a13c0033944733422503dde70d6a`, mined in block `61a73715f4d7b86a2ad123b7d9fd466a76844989497d502a3a47dfc705cea1c5` |
| [2](repetition-2/result.json) | PASS | 232-byte fixture `1a634ebdf91d3599f57e3ac681e27062702f9fb8146bda11aa293f2198696640`, mined in block `4a382f039e00e0f5f3df05e7e443c48d62b857f3914d07e4ca3f659fd912d2c8` |

In each repetition all four assertions pass:

| Assertion | What was observed |
| --- | --- |
| V008 mined bytes | The processor's RPC service returned the fixture's standard serialization for its txid, and its asset service listed the transaction in the subtree and the subtree in the block |
| V009 objects from the fabric | Merkle Service fetched the mined block and its subtree from the proof bridge with HTTP 200, each body equal to the processor's on the same route |
| V009 proof root | Broadcaster reported the transaction mined in that block, with a merkle path that computes the merkle root of the block's header |
| V009 fabric only | Merkle Service counted no libp2p announcement, and none of its requests to anything but the proof bridge named the block or its subtree |

Both 300-second captures had zero kernel drops. They hold more than 300
requests from Merkle Service to the processor's asset service, for earlier
blocks of the run's chain, so the last assertion is not passing for want of
traffic. The offline controls rejected a changed object, a changed proof, a
changed transaction and a direct fetch, and classified a missing observation
as `BLOCKED`. Both repetitions replayed to the same report on a second host
with TShark 4.6.4.

Each repetition holds the capture, the frozen plan and fixture, the runtime
profile, the processor's answers, Broadcaster's answer, Merkle Service's
metrics before and after, the cleanup report and a SHA-256 file inventory.
From the repository root, with Python 3 and TShark available:

```sh
case_dir=journals/component-qualification/2026-12-07/isi5-v009-proof-path
for repetition in "$case_dir"/repetition-*; do
  (cd "$repetition" && shasum -a 256 -c SHA256SUMS)
  python3 infra/isi5/v009/verify.py "$repetition" | diff - "$repetition/result.json"
done
```

## What the trials before these showed

Four trials while the observer was built are not retained here. Two of them
are the reason for the fourth assertion:

| Trial | Recorded state | Cause |
| --- | --- | --- |
| Second and third | Broadcaster returned a valid mined proof about two minutes after the block. Merkle Service never fetched the block from the proof bridge, and the bridges counted no object on the reverse path | The block was mined inside the processor bridge's 45-second start-up grace, so it was never published to the fabric. Broadcaster's watchdog then had Merkle Service reprocess the block from the processor directly |

The runner now waits 60 seconds after the fabric starts, and gives Broadcaster
90 seconds to return the proof, which is less than the watchdog's delay.
