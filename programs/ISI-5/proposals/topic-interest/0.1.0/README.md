# Topic interest between a host and a delivery edge

Version 0.1.0, **PROPOSED**. This proposes one draft vector for
[ISI-5](../../../0.1.0/README.md): a host tells its delivery edge which topics
it needs, and the edge delivers those topics' objects and stops when the host
withdraws or goes silent. It changes no vector of ISI-5 0.1.0. If the
laboratory adopts it, the next free identifier is V013.

ISI-5 V005 and V011 deliver objects for topics the edge was provisioned with.
This is the step before that: how the edge learns the set, and keeps it right
across loss, restarts and relays.

## Frozen references and scope

The text is the Multicast Topic Interest Protocol, proposed as BRC-223 in
[BRCs pull request 391](https://github.com/bsv-blockchain/BRCs/pull/391) at
commit `8c1a7f4d93357d0295debde811ea30522cb3fbcc`
([`transactions/0223.md`](https://github.com/jefflightweb/BRCs/blob/8c1a7f4d93357d0295debde811ea30522cb3fbcc/transactions/0223.md)).
It is not merged. Until it is, the vector's origin is `laboratory-profile`,
and the number 223 is the proposal's own.

| Implementation | Role | Pinned revision |
| --- | --- | --- |
| [shard-common](https://github.com/lightwebinc/shard-common/tree/4d28925a9af464e95ffc50664e5e5bb1e3cfbb9e/interest) v0.29.0, package `interest` | Sender and receiver state machines, wire codec | `4d28925a9af464e95ffc50664e5e5bb1e3cfbb9e` |
| [overlay-bridge](https://github.com/lightwebinc/overlay-bridge/tree/e2c9cd208c6d75204d4f59a3bc72d1628eb60a18) v0.18.2 | A host: announces the topics its overlay engine hosts | `e2c9cd208c6d75204d4f59a3bc72d1628eb60a18` |
| [interest-relay](https://github.com/lightwebinc/interest-relay/tree/08c012e89c88a1125369a67d3b6201930de674f7) v0.1.0 | A relay between hosts and an edge: one upstream session for many hosts, delivery to each | `08c012e89c88a1125369a67d3b6201930de674f7` |

All three use the same library. There is one implementation family.

## The requirement

| Behavior | Observation required |
| --- | --- |
| Announce | A datagram naming topics is acknowledged with the count and digest of the sender's whole set; the receiver's set equals the sender's |
| Change | A later datagram adds or withdraws topics. A missed datagram shows as a digest that differs, and the sender replays until the sets agree |
| Expiry | A silent sender's topics lapse after the lifetime the receiver stated |
| Restart | Either end restarts without the other losing or inventing a topic |
| Bound | A topic outside what the receiver serves the sender is refused with a status, never dropped silently |
| Address proof | The receiver holds nothing for a source address until a token it sent to that address comes back |
| Delivery | Objects of a held topic reach the host; objects of a topic no host holds do not |

## Evidence

Every run is a component qualification, retained under
`journals/component-qualification/2026-12-07/` (the two vector plans:
`2026-12-08/`). Results are
`INFRASTRUCTURE_QUALIFICATION_ONLY`.

| Plan | Subject | What it observes |
| --- | --- | --- |
| `infra/plans/multicast-interest-vectors-reference.json` | Wire grammar | The reference codec decodes each of 26 inputs (datagrams, scope values, delivery addresses) to the recorded fields, encodes it again to the same bytes, and rejects 31 invalid inputs |
| `infra/plans/multicast-interest-vectors-independent.json` | Wire grammar | A verifier written from the text alone, with Node.js built-ins, decodes the same 26, recomputes each TopicID, set digest, scope generation and group, holds the bytes of the text's three test vectors as constants, and rejects the same 31 |
| `infra/plans/multicast-interest-protocol.json` | Library | 75 tests: both state machines against each other on a simulated network with loss, duplication and reordering; restarts of each end; expiry; bounds and quotas; the token; scopes; delivery addresses; the UDP path |
| `infra/plans/overlay-bridge-interest-announcer.json` | Host | 21 tests: the announcer follows its engine's topic list against a real receiver, reports what is not delivered, and stays quiet as a standby |
| `infra/plans/interest-relay.json` | Relay | 31 tests: a chain of relays, restarts of relay and terminus, who may announce, delivery fan-out, a slow host shed, publishing upward |
| `infra/plans/interest-relay-netns.json` | Relay, real binaries | Three scenarios over routed hops in network namespaces: a two-relay chain under loss and restart, delivery to three hosts by topic, and publishing through the relay. Needs unprivileged user namespaces |

The corpus is
[`tpnil/vectors/multicast-interest-v1.json`](https://github.com/lightwebinc/multicast-test/blob/6daed9e462aa46f4d5f22b417b8016beb4609b17/tpnil/vectors/multicast-interest-v1.json)
in `lightwebinc/multicast-test`. Both vector plans bind it by digest. The two
oracles share no code. The field values of vectors the text does not print
come from the reference encoders; the text's own three vectors are anchored
to its printed bytes.

## What this does not show

| Gap | What closes it |
| --- | --- |
| The text is a proposal | BRC-223 merged, then the reference frozen at the merged commit |
| One implementation family | A second implementation of the text. The independent oracle covers the wire grammar only, not behavior |
| No run in ITCVE-2 | ITCVE-2's `joined` configuration has no receiver at its delivery edge. The relay's tests use `interest-terminus`, a test receiver built from the library. A run there needs a receiver in the open delivery edge |
| No outside observation | A capture between a host and the edge, and of the object lane, judged by a laboratory script, in the shape of the V008 observer |

## Proposed use

| Step | Vector state |
| --- | --- |
| Now | Recorded as a proposal with its component qualifications. Not in the ISI-5 catalog |
| BRC-223 merged | A draft vector in the next ISI-5 version, origin `standard`, with the corpus as its wire fixtures |
| A receiver in ITCVE-2 | A `joined` qualification and an outside observation, as V008 to V011 have |

## Provenance

Contributed by Lightweb Inc. under the Apache License, Version 2.0.
