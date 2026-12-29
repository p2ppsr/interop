# BRC-22 submit boundary vectors

Version 0.1.0, **PROPOSED**. These are the canonical request and response
vectors for the BRC-22 submission boundary, proposed as inputs to ISI-2 V002
and V006. [ISI-5](../../../../ISI-5/0.1.0/README.md) V012 references this
version by path and digest; it defines no vectors of its own. The ISI-2 0.1.0
catalog and its draft vectors retain their existing meanings.

## Frozen references and scope

The reference is BRCs commit `99ee33ea5980313a5c2b01a02a1e42569d981fd6`,
specifically [BRC-22](https://github.com/bsv-blockchain/BRCs/blob/99ee33ea5980313a5c2b01a02a1e42569d981fd6/overlays/0022.md).
[`vectors.json`](vectors.json) records each case with its classification,
clause, applicability, retained evidence and proposed use, and the observed
behavior of three implementations at pinned commits:

| Implementation | Role | Pinned revision |
| --- | --- | --- |
| [go-overlay-services](https://github.com/bsv-blockchain/go-overlay-services/tree/b77904e276ea16558e8f7f3a104a8472b95586af) v1.3.8 | Server | `b77904e276ea16558e8f7f3a104a8472b95586af` |
| [overlay-express](https://github.com/bsv-blockchain/ts-stack/tree/52d36a5ab1ae7cb9e3243ff4147558bcccde3c07/packages/overlays/overlay-express) in ts-stack | Server | `52d36a5ab1ae7cb9e3243ff4147558bcccde3c07` |
| [go-sdk](https://github.com/bsv-blockchain/go-sdk/tree/cc1ba64c171885bd4338d83648f55f43ccf2dc56) `HTTPSOverlayBroadcastFacilitator` | Client | `cc1ba64c171885bd4338d83648f55f43ccf2dc56` |

The file also states the shared setup and teardown. The go-overlay-services
revision is the one ITCVE-1 1.1.0 selects.

## Evidence

- **go-overlay-services: runtime observations.** The harness
  [`tests/tpnil/brc22`](https://github.com/lightwebinc/overlay-bridge/tree/2bf3faca12c0b2b25ff3b941083cea2e529f1fca/tests/tpnil/brc22)
  in `lightwebinc/overlay-bridge` sends every vector through the server's own
  HTTP routes, under both `RegisterRoutes` and
  `RegisterRoutesWithErrorHandler`, in front of an engine that records the
  topics it is handed, and points the go-sdk client at the running server.
- **overlay-express: source observations**, each with its file and line, and
  the same observations at runtime. The harness
  [`tests/tpnil/overlay-express`](https://github.com/lightwebinc/overlay-bridge/tree/002443549a36432836ac56b239dccf84be7c7636/tests/tpnil/overlay-express)
  starts the released package's own `OverlayExpress` class in front of an
  engine that records the topics it is handed, and sends the vectors through
  its own `POST /submit` route. Releases 2.8.0 and 2.9.1 each give every
  recorded result: plans `infra/plans/overlay-brc22-submit-boundary-express-2.8.0.json`
  and `-2.9.1.json`, journals `journals/component-qualification/2026-12-08/`.
- The run is retained as the component qualification
  `OVERLAY-BRC22-SUBMIT-BOUNDARY-GO`: plan
  `infra/plans/overlay-brc22-submit-boundary-go.json`, which names this
  `vectors.json` as a digest-bound input through `${LAB_ROOT}`, and journal
  `journals/component-qualification/2026-11-24/overlay-brc22-submit-boundary-go/`.
  An earlier run, of 2026-11-08, read the same vectors from a location under
  ISI-5 and is retained beside it under `2026-11-08/`.
- **go-overlay-services v1.3.10: the same observations.** The plan
  `infra/plans/overlay-brc22-submit-boundary-go-v1.3.10.json` runs the same
  harness at `lightwebinc/overlay-bridge` commit
  `4cbdb734509b90b718c39693db1c7231992eddb7`, whose test module requires
  go-overlay-services v1.3.10 (`9767795af0fae69820e635e0f1f9bbdacc3c7d98`) and
  go-sdk v1.7.8. Every vector is observed as recorded for v1.3.8. Journal
  `journals/component-qualification/2026-12-07/overlay-brc22-submit-boundary-go-v1.3.10/`.

## Classifications

| Classification | Meaning |
| --- | --- |
| standard | BRC-22 states the required behavior; the vector carries an independent expected result derived from the cited clause |
| extension | A behavior BRC-22 does not define that both servers provide; recorded so a substitution matrix does not mistake it for a requirement |
| open-interpretation | BRC-22 is silent and the implementations differ; needs a laboratory interpretation before it is scored |

## Findings

| Vector | Classification | Observation |
| --- | --- | --- |
| `brc22.topics.json-array` | standard | Both servers accept the specified JSON array, and the go-sdk client sends it. |
| `brc22.topics.comma-list` | extension | Both servers also accept a comma-separated list. |
| `brc22.topics.whitespace-in-json-elements` | open-interpretation | go-overlay-services trims each topic name; overlay-express passes JSON elements through unchanged. |
| `brc22.topics.empty-entry` | open-interpretation | go-overlay-services drops empty entries; overlay-express rejects the request. |
| `brc22.topics.duplicate` | open-interpretation | go-overlay-services removes duplicates; overlay-express forwards the list as sent. |
| `brc22.topics.empty-array` | open-interpretation | go-overlay-services rejects an empty list; overlay-express forwards it to the engine. |
| `brc22.topics.non-string-element` | standard | Both servers reject a non-string element. go-overlay-services answers HTTP 400 under `RegisterRoutesWithErrorHandler` and HTTP 500 under `RegisterRoutes`, which keeps Fiber's default error handler. |
| `brc22.response.topic-keyed` | standard | overlay-express returns the topic-keyed object of step 5. go-overlay-services wraps the same map in an object under the key `STEAK`. |
| `brc22.response.client-decoding` | standard | Against go-overlay-services, the go-sdk client reads the wrapper key as a topic named `STEAK` and reports success with no admitted outputs and no error. |
| `brc22.response.ancillary-field-name` | extension | The ancillary transaction field is `ancillaryTxIDs` in go-overlay-services and `ancillaryTxids` in go-sdk. BRC-22 does not define it. |

The wrapped response is the one difference from a standard clause. ITCVE-1
1.1.0 already maps that envelope into the SDK-facing topic map in its
controlled host. A host that uses `RegisterRoutes`, as the ITCVE-1 1.1.0 host
does, answers a rejected header with HTTP 500. These vectors state the
underlying boundary, so that a substitution matrix can score a server or a
client against BRC-22 itself.

go-overlay-services v1.3.5 accepted only a comma-separated list, without
trimming. v1.3.8 accepts both encodings, so the comma list is classified as an
extension.

## Proposed use

| Vector set | ISI-2 | ISI-5 V012 (by reference) |
| --- | --- | --- |
| standard | V002 request and response assertions; V006 boundary inventory entries with independent expected results | Scored request and response assertions |
| extension | V006 inventory entries, recorded as supported or not supported, never as failures | Recorded the same way |
| open-interpretation | Held out of scoring until a versioned laboratory interpretation fixes the expected result | Held out the same way |

The vectors use only BRC-22's example topic names and carry no transaction
data.

## Provenance

Contributed by Lightweb Inc. under the Apache License, Version 2.0.
