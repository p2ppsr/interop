# ISI-4 optional payment outcome exercise 0.1.0

A wallet can decline an unsigned request or report a shortfall. A reply
that also carries a transaction identifier leaves the transfer unresolved.
Clearing the first attempt in that case could let a user pay twice.

This proposal adds a source exercise alongside [wallet recovery](../../wallet-recovery/0.1.0/README.md)
and [reader consent](../../reader-consent/0.1.0/README.md). It preserves
earlier profiles, requirements and results. It covers outgoing payments and
returns. The receiver credit and its acknowledgment remain separate.

## Collection

Run `node --test test/payment-outcome.test.mjs` with the repository Node
version to exercise the [synthetic collector](../../../../../test/payment-outcome.test.mjs)
and [observer](../../../../../src/payment-outcome.mjs). Each run has the
claim `LAB_SELF_TEST_ONLY`. A source adapter must isolate storage, wallet,
funding and delivery. Use fixture identities. Disable external network
access. Freeze the following inputs before the run.

| Pin | Input |
| --- | --- |
| `walletSha256` | Wallet implementation, including the provider serializer |
| `applicationSha256` | Caller, outcome classifier and pending-payment storage |
| `adapterSha256` | Collector and fault injection code |
| `environmentSha256` | Runtime, transport, dependency locks and fixtures |
| `boundary` | One of `provider`, `https`, `json` or `wire-json` |

Call `runPaymentOutcome(collect, pins)` separately for each selected boundary.
For each supplied ID (`send/<case>` or `return/<case>`), start a distinct
reviewed payment and record the original attempt identifier. After the
operation, reopen its record, verify whether a second begin is refused and
tear down the isolated state. Return the trace described below. Retain the
underlying observations separately. Bound each wait. Use `null` to record a
blocked fixture, and distinguish it from an intentionally dropped response.

The provider exercise injects the error before wallet serialization.
A mixed reply must reach the application as an uncertain outcome. Transport
exercises inject the raw HTTP 400 response into the selected bound session.
Capture it before SDK conversion. Verify the actual selected route, including
the transition from binary discovery to JSON for `wire-json`. Run both
directions even when return amounts and send fees differ.

## Evidence and acceptance

Each trace contains the actual `boundary`, `direction`, injected `input`,
injection `stage` (`derive`, `propose`, `sign` or `deliver`),
ordered `events`, observed `reply`, application `guidance` and `checkpoint`.
Use the case name for the input after removing the stage prefix (`derive-`,
`late-`, `proposal-` or `delivery-`). Record the actual injection point independently of any later calls.
A result with uncertain guidance must
have checkpoint `original-blocks-retry`. Verify the reloaded identifier still
matches and a second begin returns the original. All other checkpoints must
be `cleared`. Count every corresponding wallet or transport call in order.
A sign event records invocation. It does not establish completion.

| Case | Events after bind | Reply | Guidance |
| --- | --- | --- | --- |
| `declined` | propose | declined | declined |
| `shortfall` | propose | shortfall | shortfall |
| `mixed-decline`, `mixed-shortfall` | propose | uncertain for provider, transaction-id for raw HTTP | uncertain |
| `derive-shortfall` | derive | shortfall | shortfall |
| `text-only` | propose | text | uncertain |
| `proposal-timeout` | propose | no-reply | uncertain |
| `late-declined`, `late-shortfall` | propose, sign | declined or shortfall respectively | uncertain |
| `late-mixed-decline`, `late-mixed-shortfall` | propose, sign | uncertain | uncertain |
| `delivery-timeout` | propose, sign, deliver | no-reply | uncertain |
| `delivered` | propose, sign, deliver | acknowledged | delivered |

All traces start with `bind`. Count `derive` only for the dedicated
pre-proposal failure. Count `deliver` for the recipient transfer. An
acknowledgment must match the original transaction and output.
The provider exercise collects all 26 traces. Each HTTP exercise collects
the first four cases in both directions, eight traces per boundary.
Use structured refusals with `ERR_PERMISSION_DENIED` and structured
shortfalls with numeric code 7 and valid amounts. Add a fixture transaction
identifier to those same errors for the mixed cases. A plain message
claiming insufficient funds supplies only text.

Retain the original `reportSha256` separately when collecting evidence.
Call `verifyPaymentOutcome(report, pins, retainedSha256)` to check the prior
digest and recompute the report using independently retained pins. Verification
checks internal consistency and agreement with the retained digest. Its
reliability depends on the original observations and independent custody of
the digest. A complete run may contain failures and blocks. A missing response
or invalid plan is an evidence error. The observer grades synthetic traces.
Collectors are responsible for storage, transport and acknowledgment checks.
