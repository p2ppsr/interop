# Reader access and single-payment recovery

**Optional ISI-4 source exercise, version 0.1.0.** Can a person check access,
decline or approve a purchase, and recover an earlier payment without paying
twice? This proposal supplements [wallet recovery](../../wallet-recovery/0.1.0/README.md)
and [session binding](../../wallet-session/0.1.0/README.md). Historical catalogs
and results remain unchanged.

## Scope and execution

The [observer](../../../../../src/reader-consent.mjs) evaluates
`LAB_SELF_TEST_ONLY` traces. Run `node --test test/reader-consent.test.mjs`
from the repository root with the pinned Node version. The [test adapter](../../../../../test/reader-consent.test.mjs)
uses synthetic identities, funds and history. It exercises the oracle, including
deliberate regressions. This scope excludes native UI, real payments and
conformance results.

For a source integration, freeze the wallet, reader, adapter and environment
before collecting evidence. The environment covers the SDK, permission
manager, dependency locks, network and fixture configuration. Supply SHA-256
digests of the four inputs as `walletSha256`, `readerSha256`, `adapterSha256`
and `environmentSha256`, plus the receipt lookup policy as `receiptPermission`.
Use `prompt` for a wallet requiring a separate label read grant or
`preauthorized` for an existing right to read the exact receipt. Free reading
itself never grants a wallet history or spending right.

Pass these pins to `runReaderConsent(collect, pins)`. The collector takes a
case ID, creates isolated state and returns a terminal result and ordered
events. Observe prompts, concrete wallet calls, storage and submission at their
respective boundaries. Normalize implementation-specific identifiers to
fixture aliases only after comparing actual values. Retain source evidence
separately. The collector must bound terminal waits and record a stranded
caller as `pending`. Return `null` for an unavailable fixture. A missing
response is a collection error. Destroy trial state after capture.

## Cases

| Case | Required observation |
| --- | --- |
| `read-two-pages` | Approve one free visit, identify the reader, sign the reading challenge and display two pages. No payment request. |
| `identity-wrong-use`, `reader-wrong-use` | Start cold with an encryption request using the identity or reader protocol and an explicit peer. Refuse it before a visit prompt or raw operation. |
| `clear-pending` | Close an open visit request. The original caller receives cancellation and the identity stays private. |
| `switch-during-reservation` | Switch profiles on the same network while reserving the intent. Neither wallet prepares a payment. |
| `legacy-purchase` | A provider without optional session binding yields update guidance before any purchase. |
| `deny-payment` | After free access, review a separate 25-unit payment with a one-unit fee. Refusal aborts the unsigned draft and cancels the reservation. |
| `approve-once` | Obtain explicit approval for the total of 26. Save and submit only the prepared original. Refuse a substituted ID and another submission. |
| `recover-active`, `recover-restarted` | Lose the payment response and retain only the purchase intent. Verify the original in the same visit and after reopening with no visit state. |
| `ambiguous-receipt`, `unrelated-receipt` | Present two candidate receipts or a different intent. Keep the outcome unresolved with no new spend. |
| `deny-lookup` | With the prompt policy, declining the receipt read must stop before history access. |

The recovery rows exercise an explicit user request for a single label with
all-label matching, labels included and a two-row limit to detect ambiguity.
Request permission even if the wallet already has it. The adapter maps only
the exact purchase label to `reader purchase A` and only a verified original
receipt to `original`. These rows test lookup and selection. Subsequent
redelivery and merchant entitlement require separate evidence.

## Replay

Use `verifyReaderConsent(record, pins)` with the independently frozen pins.
It recomputes every outcome, the aggregate and the canonical digest. Each
case records PASS, FAIL or BLOCKED. Verification checks the report's internal
consistency and observes no external effects. A verified report may contain
failures or blocks. Review both counts before accepting the tested behavior.
