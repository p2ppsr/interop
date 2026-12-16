# ISI-5 V010 repair-under-loss observation, contributor-operated

Claim: `INFRASTRUCTURE_QUALIFICATION_ONLY`. Lightweb Inc., the contributor of
ISI-5, ran `infra/isi5/v010/run.sh` twice on one Linux/amd64 host of its own,
at laboratory revision `181eb01640040f6817106a3209c0c08a73dddb4c`. These are
not the laboratory's independent observations; the
[V010 workflow](../../../../.github/workflows/isi5-v010-qualification.yml)
exists to make those. Each repetition started the ITCVE-2 processor,
Broadcaster and fabric from the pinned `lightwebinc/multicast-test` revision
`4b150b526236b5ad2ad7e80e1c3efdb9ea67683b`, on a host cleared of containers
and volumes, with Docker Engine 29.10.1, Go 1.27.3 and TShark 4.4.19.

Each repetition froze 116 Extended Format transactions and submitted 8
without loss, 100 under a 5 percent loss on IPv6 UDP into the delivery edge,
and 8 without loss.

| Repetition | Result | Packets the loss dropped | Repair requests | Frames sent again | Of those, carrying a frozen transaction | Lane |
| --- | --- | --- | --- | --- | --- | --- |
| [1](repetition-1/result.json) | PASS | 4 | 15 | 3 | 2 | 116 transactions, each once |
| [2](repetition-2/result.json) | PASS | 10 | 19 | 7 | 7 | 116 transactions, each once |

The fixture sets are
`1dde0c6a831697e64f2070f64f790c0d9012d1ccf224fcdb238ec8c2a28678d5` and
`5831681d5b533d31499a9218a6c1c539048780816092c139bcbd999a64ffc051`. In each
repetition all four assertions pass:

| Assertion | What was observed |
| --- | --- |
| Loss applied | The kernel's queue statistics for the delivery edge's link, read before the loss was lifted, show a 5 percent loss and the dropped packets above |
| Repair on the fabric | While the loss was in force, the delivery edge sent the retransmission endpoint repair requests, the endpoint answered them, and it sent the fabric frames that carry transactions submitted under the loss |
| Each delivered once | The transaction lane into the processor bridge carried exactly the 116 frozen transactions, each once and unchanged, from the delivery edge's address |
| All mined | The processor's asset service lists every one in a subtree of a block mined during the run |

The counts are not rates. A dropped packet is not always a transaction frame,
and the delivery edge also sends requests that probe the end of a flow, so
requests outnumber resent frames. The retransmission endpoint answers a
request on the request's own channel and sends the frame again to the
fabric's group, where every delivery edge can take it.

Both captures in each repetition had zero kernel drops. The offline controls
rejected a missing, a repeated and a changed transaction and another loss
rate, and classified a run without dropped packets, without a resent
transaction or without a lane observation as `BLOCKED`. Both repetitions
replayed to the same report on a second host with TShark 4.6.4.

Each repetition holds both captures, the frozen plan and fixture set, the
runtime profile, the queue statistics, the times the loss was applied and
lifted, the processor's listings, the cleanup report and a SHA-256 file
inventory. From the repository root, with Python 3 and TShark available:

```sh
case_dir=journals/component-qualification/2026-12-07/isi5-v010-repair-under-loss
for repetition in "$case_dir"/repetition-*; do
  (cd "$repetition" && shasum -a 256 -c SHA256SUMS)
  python3 infra/isi5/v010/verify.py "$repetition" | diff - "$repetition/result.json"
done
```
