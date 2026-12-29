# ISI-5 V011 overlay delivery observation, contributor-operated

Claim: `INFRASTRUCTURE_QUALIFICATION_ONLY`. Lightweb Inc., the contributor of
ISI-5, ran `infra/isi5/v011/run.sh` twice on one Linux/amd64 host of its own,
at laboratory revision `932c05e1a0ea365d36339275401202be0b56e9ab`. These are
not the laboratory's independent observations; the
[V011 workflow](../../../../.github/workflows/isi5-v011-qualification.yml)
exists to make those. Each repetition started the ITCVE-2 processor,
Broadcaster, fabric and overlay tier from the pinned
`lightwebinc/multicast-test` revision
`4b150b526236b5ad2ad7e80e1c3efdb9ea67683b`, on a host cleared of containers
and volumes, with Docker Engine 29.10.1, Go 1.27.3 and TShark 4.4.19.

| Repetition | Result | Observed data |
| --- | --- | --- |
| [1](repetition-1/result.json) | PASS | One 307-byte Atomic BEEF `acd63910bdbf272794bfb2aa1ae4a8ff288cde35d40ea4ae7b2ce860d9238b6b` |
| [2](repetition-2/result.json) | PASS | One 306-byte Atomic BEEF `afdbceea7377ba4d9cd6b1284f6f8f0eeff4e03f76172acb395a5d3041306555` |

In each repetition all five assertions pass:

| Assertion | What was observed |
| --- | --- |
| Delivered on the lane | Before the repeat, the delivery lane into the receiving bridge carried the frozen object once, whole on one connection, from the delivery edge's address |
| Submitted to the engine | The receiving host was handed one submission: the frozen object as its body, the run's topic, from its bridge's address. It answered with an admittance of output 0 |
| No other route | The two hosts exchanged no packet of any protocol. Only the bridge and the observer asked the receiving host anything. It opened connections only to its bridge's header service and to its database, and never named the other host's database there |
| Lookup | Before the submission neither host held the output. After it both answered the same lookup with one output, index 0, whose BEEF holds the fixture transaction |
| A repeat admits nothing | Twenty seconds after a second identical submission both hosts still answered with one output |

Three things the reports record without judging them:

| Observation | Detail |
| --- | --- |
| The topic header's form | The receiving bridge names the topic to its engine as a comma-separated list of one. BRC-22 specifies a JSON array; go-overlay-services reads both |
| The repeat on the lane | The lane carried the object once in all: the repeated submission was not delivered a second time |
| The hosts' database | Both hosts keep their state in one MongoDB server, in separate databases. The capture includes the receiving host's database traffic for that reason |

Both captures had zero kernel drops. The offline controls rejected a changed
submission, a second lane delivery, a packet between the hosts, a mention of
the other host's database and a second output, and classified a missing
observation as `BLOCKED`. Both repetitions replayed to the same report on a
second host with TShark 4.6.4.

Each repetition holds both captures, the frozen plan and object, the
transaction in Extended Format, the component record, each lookup answer, the
two submission answers, the time of the repeat, the cleanup report and a
SHA-256 file inventory. From the repository root, with Python 3 and TShark
available:

```sh
case_dir=journals/component-qualification/2026-12-07/isi5-v011-overlay-delivery
for repetition in "$case_dir"/repetition-*; do
  (cd "$repetition" && shasum -a 256 -c SHA256SUMS)
  python3 infra/isi5/v011/verify.py "$repetition" | diff - "$repetition/result.json"
done
```
