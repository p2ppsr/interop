# BRC-24 lookup boundary vectors

Version 0.1.0, **PROPOSED**. These are request and response vectors for the
BRC-24 lookup boundary, `POST /lookup`, proposed as inputs to ISI-2 V003 and
V006. They are the lookup counterpart of the
[BRC-22 submit boundary vectors](../../brc22-submit-boundary/0.1.0/README.md).
The ISI-2 0.1.0 catalog and its draft vectors retain their existing meanings.

## Frozen references and scope

The reference is BRCs commit `99ee33ea5980313a5c2b01a02a1e42569d981fd6`,
specifically [BRC-24](https://github.com/bsv-blockchain/BRCs/blob/99ee33ea5980313a5c2b01a02a1e42569d981fd6/overlays/0024.md).
[`vectors.json`](vectors.json) records each case with its classification,
clause, input, expected result where the text gives one, and the observed
behavior of each implementation:

| Implementation | Role | Pinned revision |
| --- | --- | --- |
| [go-overlay-services](https://github.com/bsv-blockchain/go-overlay-services/tree/9767795af0fae69820e635e0f1f9bbdacc3c7d98) v1.3.10 | Server | `9767795af0fae69820e635e0f1f9bbdacc3c7d98` |
| [`@bsv/overlay-express`](https://www.npmjs.com/package/@bsv/overlay-express) 2.8.0 and 2.9.1, from [ts-stack](https://github.com/bsv-blockchain/ts-stack/tree/main/packages/overlays/overlay-express) | Server | The released packages, by the integrity in each harness lock file |
| [go-sdk](https://github.com/bsv-blockchain/go-sdk) v1.7.8 `HTTPSOverlayLookupFacilitator` | Client | The version the harness module requires |

The boundary is the HTTP route alone. A stand-in engine records the question
it is asked and returns the answer each vector states, so no chain, storage or
lookup service is involved. What a lookup service finds is outside these
vectors.

## Evidence

Every observation is a runtime observation, except one that says why no run
can show it. Where a vector states an expected result, each harness works out
whether the response meets it and requires the verdict the vector records.

- **go-overlay-services.** [`tests/tpnil/brc24`](https://github.com/lightwebinc/overlay-bridge/tree/002443549a36432836ac56b239dccf84be7c7636/tests/tpnil/brc24)
  in `lightwebinc/overlay-bridge` sends every vector through the server's own
  routes, under both `RegisterRoutes` and `RegisterRoutesWithErrorHandler`. It
  points go-sdk's facilitator at the running server, and at the octet-stream
  answer recorded for overlay-express. Plan
  `infra/plans/overlay-brc24-lookup-boundary-go.json`.
- **overlay-express.** [`tests/tpnil/overlay-express`](https://github.com/lightwebinc/overlay-bridge/tree/002443549a36432836ac56b239dccf84be7c7636/tests/tpnil/overlay-express)
  starts the released package's own `OverlayExpress` class and sends every
  vector through its own route. The octet-stream answer is read field by
  field, its BEEF is parsed, and the whole body must equal the recorded bytes,
  which are the same on both releases. Plans
  `infra/plans/overlay-brc24-lookup-boundary-express-2.8.0.json` and
  `-2.9.1.json`.
- Each plan names `vectors.json` as a digest-bound input and requires every
  recorded observation. Journals:
  `journals/component-qualification/2026-12-08/`.

## Classifications

| Classification | Meaning |
| --- | --- |
| standard | BRC-24 states the required behavior; the vector carries an expected result derived from the cited clause |
| extension | A behavior BRC-24 does not define; recorded so a substitution matrix does not mistake it for a requirement |
| open-interpretation | BRC-24 is silent or does not settle the case; needs a laboratory interpretation before it is scored |

## Findings

| Vector | Classification | Observation |
| --- | --- | --- |
| `brc24.request.service-and-query`, `brc24.request.empty-query-object` | standard | Both servers pass the service and the query object to the engine. go-overlay-services re-encodes the query, so its member order is not the request's. |
| `brc24.request.missing-service` | standard | Both servers reject a question that names no service, without asking the engine. |
| `brc24.request.unsupported-service` | standard | When the engine refuses the service, both servers answer with an error. |
| `brc24.request.legacy-provider-field` | open-interpretation | Neither server reads `provider`; both reject the question as naming no service. The text deprecates the member and allows it for legacy compatibility. |
| `brc24.request.not-json` | open-interpretation | Both servers reject it. The text does not say what a node does with a body that is not JSON. |
| `brc24.request.missing-query` | open-interpretation | Both servers reject it. |
| `brc24.request.query-null`, `brc24.request.query-string`, `brc24.request.query-array` | open-interpretation | go-overlay-services rejects a query that is not a JSON object; overlay-express passes any JSON value to the engine. |
| `brc24.response.output-list` | standard | Both servers return the output list with `beef` as a list of byte values. go-overlay-services adds a `result` member. |
| `brc24.response.context` | standard | overlay-express returns the context bytes. On go-overlay-services no lookup service can return them: the answer type has no context member. |
| `brc24.response.empty-output-list` | open-interpretation | overlay-express returns `"outputs": []`; go-overlay-services returns `"outputs": null`. The text shows no answer with zero outputs, so a client must be ready for both. |
| `brc24.response.octet-stream` | open-interpretation | Asked with `X-Aggregation: yes`, overlay-express answers in the octet-stream form; go-overlay-services does not read the header and answers in JSON, which the text permits. go-sdk's client sends the header on every question and decodes both answers. From the octet-stream answer it returns a BEEF it builds itself and no context bytes. |
| `brc24.response.freeform` | extension | overlay-express returns the service's value as `result`; go-overlay-services returns it encoded as a JSON string. |
| `brc24.response.client-decoding` | standard | go-sdk's client decodes go-overlay-services' output list. |

A rejected request is answered with HTTP 400 by overlay-express. By
go-overlay-services it is answered with HTTP 500 under `RegisterRoutes`, which
keeps Fiber's default error handler, and with 400 or 500 under
`RegisterRoutesWithErrorHandler`, depending on where the request fails. The
vectors record the status of each; BRC-24 names none.

The octet-stream form has two open points in the text: it names no way for a
client to ask for the form, and it gives its fields without their integer
encodings or the byte order of the txid. The vector records the bytes
overlay-express sends, as the form in use.

## Proposed use

| Vector set | ISI-2 |
| --- | --- |
| standard | V003 request and response assertions; V006 boundary inventory entries with expected results |
| extension | V006 inventory entries, recorded as supported or not supported, never as failures |
| open-interpretation | Held out of scoring until a versioned laboratory interpretation fixes the expected result |

The vectors use BRC-24's example service name. One vector, the octet-stream
answer, carries a real transaction from a regtest chain, because that form is
built from the outputs' transactions.

## Provenance

Contributed by Lightweb Inc. under the Apache License, Version 2.0.
