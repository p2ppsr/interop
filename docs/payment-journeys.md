# Reproduce wallet payment regressions

The [proposed payment journeys](../programs/ISI-4/proposals/payment-journeys/0.1.0/README.md)
cover native Send/Receive, PeerPay delivery and Mountaintops recovery. Generate
the complete coverage inventory with:

```sh
node bin/tpnil.mjs payment-matrix --summary
node bin/tpnil.mjs payment-matrix > out/payment-matrix.json
```

The matrix reports unexecuted cells as BLOCKED. It is independent of the retained
eight-vector ToDo results and does not qualify any wallet for payments.

## Replay an interrupted payment

The [wallet recovery proposal](../programs/ISI-4/proposals/wallet-recovery/0.1.0/README.md)
tests a lost signing reply, temporary permissions, reviewed costs, signed and
legacy recipient paths, an interrupted HTTP purchase, storage replay and
optional UMP continuity. Generate a new local synthetic pack and compare its
offline replay with the original result.

```sh
mkdir -p out
node scripts/create-wallet-recovery-self-test.mjs out/recovery > out/recovery-result.json
node bin/tpnil.mjs evaluate-wallet-recovery out/recovery/plan.json out/recovery/record.json out/recovery > out/recovery-replay.json
cmp out/recovery-result.json out/recovery-replay.json
node --test test/wallet-recovery.test.mjs
```

The generator requires a new directory. Its signed fixture and outcomes
carry `LAB_SELF_TEST_ONLY`. For an independently collected engineering pack,
pass its frozen plan, record and evidence directory to the same evaluator.
Review the individual outcomes, including BLOCKED and FAIL, even on a
successful replay. This command makes no network request.

## Check delivery across two receiving services

Run `node --test test/payment-routing.test.mjs` to exercise the
[routing observer](../src/payment-routing.mjs) and its negative controls.
This rehearsal runs in the Foundation test suite. It covers selected
conditions from PAY-01 through PAY-04 and PAY-07 in the
[proposed profile](../programs/ISI-4/proposals/payment-journeys/0.1.0/profile.json).
Each of eleven conditions runs twice in both directions with a fresh ledger
and separate inboxes, for 44 attempts.

| Condition | Independent observation |
| --- | --- |
| Missing, unavailable, conflicting or invalid discovery | The sender stops before creating a payment. The sender's own service cannot stand in for an unknown receiving service. |
| Single advertisement or explicit receiver link | The designated service stores the token. The recipient's ledger remains empty until retrieval. |
| Stale advertisement | The wrong service accepts the message and the intended inbox is empty. Correcting the route preserves the token digest, transaction ID and output index. A different identity or amount cannot redirect the original. |
| Alternate inbox | The receiver checks another service only after opting in. The next session returns to the configured service. |
| Lost relay reply | Retrying the saved delivery yields a duplicate refusal for the same token. One payment was created and submitted. |
| Lost inbox acknowledgement or a delayed copy under a new ID | A new session acknowledges the existing credit without another credit attempt. The output and value survive the restart. |

For a local source exercise, import `runPaymentRouting(createPair)`.
The [reference fixture](../test/payment-routing.test.mjs) documents the
adapter methods. The factory receives the direction, variant, repetition,
amount and a fresh trace. Populate the trace at the wallet, relay and ledger
boundaries. Use one row per event, including unsuccessful retries. The
`stored` and `duplicates` rows bind a route label, SHA-256 digest of the
canonical remittance token, output reference and amount. Read `balance()`
from the recipient store independently of the application's success state.
Recreate clients on `reopen()`, retaining the underlying stores. Simulate
transport faults only on isolated services. Keep payment bytes, receipt
links, credentials and personal data out of the report.

An unsupported operation raises `UnsupportedRoute` and records BLOCKED.
Failed assertions record FAIL. An observer or cleanup error aborts execution.
Review the returned summary and preserve the complete attempt list and its
digest. All results carry `LAB_SELF_TEST_ONLY`. Native wallet qualification
still requires admitted artifacts, controlled funding, authenticated services,
UI observations and spendability evidence.

## Verify an already credited payment after restart

The [optional PAY-04 replay](../src/payment-replay.mjs) has its own
`tpnil-routing-replay@2.0.0` report. The 44-attempt routing exercise above
keeps its original criteria and results. To run both synthetic fixtures,
use `node --test test/payment-routing.test.mjs test/payment-replay.test.mjs`.

Call `runPaymentReplay(collect, { relay, signedDirections })` with
`relay` set to `legacy` or `conditional`. List the directions requesting a
signed receipt (`A-to-B`, `B-to-A`, both or neither) before collection.
Each direction repeats a lost acknowledgement and a delayed copy under
a new ID twice. Conditional relays also run each case with a competing
notice arriving under the same ID just before deletion. This gives eight
legacy attempts or sixteen conditional attempts.

| Delivery after restart | Expected evidence |
| --- | --- |
| Ordinary delivery on a legacy relay | Two durable credit reads around a fresh authenticated lookup. The matching notice remains on the service and the wallet suppresses the credited payment. No deletion request. |
| Original requesting a signed receipt after a lost acknowledgement | One independently verified, free receipt before the first acknowledgement. After restart the wallet verifies the original and its credit again and retries the acknowledgement without another receipt. A late copy has its own ordinary ID. |
| Conditional relay | Every acknowledgement names the exact host, ID and revision. A match clears only that notice. Replacement yields 409 and leaves the new notice intact, with no fallback by ID. |

The [fixture](../test/payment-replay.test.mjs) defines the trace format.
Each collector call uses a fresh output and isolated stores. Read the
original from the sender, the notice and remaining rows from the relay,
and the credit from recipient storage. Bind `scope` to the network,
recipient, authenticated sender and derivation. Use SHA-256 digests for
the scope, message IDs and remittance tokens. Record all import attempts,
authenticated reads, positive credit lookups and writes in order, including
failed writes. Verify a requested signature independently against the
original before recording `verified`. Record `actionable: false` only after
observing that the wallet no longer offers the credited payment for action.
Both the initial session and the replay require this observation. A legacy
receipt retry cannot establish protection against a concurrent replacement.

These `LAB_SELF_TEST_ONLY` reports retain each attempt. An explicitly
unavailable capability raises `UnsupportedRoute` and records BLOCKED.
Missing or conflicting proof fails the affected assertion. The collector
owns cleanup and must propagate unexpected errors.

## Check whether a recipient can spend an unmined payment

The [optional pickup check](../src/payment-pickup.mjs) evaluates one
isolated direction at a time. It leaves the routing and replay reports
unchanged. Run `node --test test/payment-pickup.test.mjs` for the
[trace examples](../test/payment-pickup.test.mjs).

Call `runPaymentPickup(collect, { amount, pickup, receipt, ack })`. Fix
these values before collecting evidence. Start with an empty recipient
wallet. Bind each payment to its amount, original `txid:index` and a
SHA-256 `scope` covering network, recipient, authenticated sender and
derivation. Observe the approved total and actual debit separately.
Record every creation, submission, import and relay write. A recipient
provider checking the same bytes must establish the original transaction
identity independently. Record its `ACCEPTED_BY_NETWORK`, `SEEN_ON_NETWORK`
or `SEEN_MULTIPLE_NODES` verdict. The fixture simulates provider responses.
A simulated verdict proves behavior under that response only.

| Pickup | Expected observation |
| --- | --- |
| `unmined` | Network acceptance of the original, one spendable credit and the full amount available before and after reopening the wallet. Build an unsigned draft with that output as the only input. Abort it without posting and check the balance again before mining. |
| `no-pickup` | The original was stored, but an authenticated read of the intended inbox is empty. The recipient has no credit. |
| `intake-only` | The original arrived. The provider reported only `RECEIVED` during import. The notice remains and the balance stays unchanged. |

The last two rows are negative controls. Only `unmined` demonstrates
spendability. Use `receipt: 'none'` for ordinary delivery, `verified` for
a confirmed receipt, `reply-lost` when the sender verifies a receipt
despite an interrupted reply, or `undelivered` when no receipt arrives.
Verify signatures independently against the original. Only verified
receipts support the sender state `received`. Record relay cleanup
separately as `ack: 'none'`, `cleared` or `lost`. A lost acknowledgement
in this trial leaves the original on the relay. Observe passive restart
before any explicit recovery.

Results carry `LAB_SELF_TEST_ONLY`. The collector owns isolation, fresh
authenticated reads, signature checks and cleanup. Retain digest references
instead of secrets or payment bytes. Raise `UnsupportedRoute` for an
unavailable capability. Missing, malformed or unexpected fields fail the
check. Failures omit the supplied trace and retain its digest when
available. Unexpected collector errors propagate.

## Check pickup with and without a signed receipt

The [PAY-04 receipt exercise](../infra/payments/peerpay-current/receipt.mjs)
separates recipient credit, conditional notice removal and a signed statement.
Both paths credit one original output and clear one notice. Only the signed
path issues a free receipt. A changed signature must fail verification.

| Recipient path fixed before the run | Receipt result | Sender on recheck and reopen |
| --- | --- | --- |
| Ordinary acceptance without receipt issuance | `UNSUPPORTED` | Submitted |
| Acceptance with a verified signature | `VERIFIED` | Received |

A missing receipt tells the sender neither whether the recipient issues receipts
nor whether pickup succeeded. The sender has no reason to require another
delivery or payment. The observer checks both reads, the original scope and
amount, and the ordered effects. It rejects any repeated debit, delivery,
credit or cleanup. A missing required signature fails the signed case. An
unavailable collector records BLOCKED through `UnsupportedRoute`.

Run the two cases in a dedicated process. Set `FRONTEND` to a trusted,
lockfile-installed package directory with Message Box client 2.11.0 sharing
SDK 4.6.0. The separate synthetic wallet fixture uses its existing lockfile.
Keep the report and both lockfiles for replay.

```sh
npm ci --ignore-scripts --prefix infra/payments/peerpay-notice
node infra/payments/peerpay-current/receipt.mjs "$FRONTEND"
node --test test/payment-pickup.test.mjs
```

This self-test expects both named synthetic controls to pass. It prints
the structured report and exits nonzero on a missing, failed or blocked
control. The observer preserves each recorded outcome.

The driver uses an in-memory relay and fresh clients over the retained
journal and ledger. It projects sender status and retry requirements from
SDK evidence. To check an application, pass a collector to `runReceiptPickup`
that observes the actual sender state and actions. The
[tests](../test/payment-pickup.test.mjs) show the trace format.
These `LAB_SELF_TEST_ONLY` checks exercise no live relay, native UI or network
acceptance. The separate pickup exercise above covers unmined spendability.

## Exercise authenticated PeerPay notices

The [inbox recovery replay](../infra/payments/peerpay-inbox/README.md)
exercises the receiving application across authenticated HTTP, live
arrivals, interrupted reads, reopen and bulk acceptance. The
[December 28 Rust peer replay](../infra/payments/peerpay-current/README.md)
separates successful receipt from a missing message ID on the return path.

The [PeerPay notice replay](../infra/payments/peerpay-notice/README.md)
runs the TS client and pinned Rust payment routines over isolated fixtures.
It separates route selection, relay acceptance, envelope support, spendability
and receipt recovery. Each result set retains two attempts at each of 23
conditions, including both unchanged vendor paths and the provisional adapter.
These laboratory controls are independent of the 44 routing attempts above.

The [packed client comparison](../infra/payments/packed-candidate/README.md)
repeats the cases with the released clients, then with local packages on the
pinned and candidate SDKs. It preserves the original peer failures alongside
the repair control and checks the same storage and spending outcomes.

## Reopen the selected primary

The [storage replay](../infra/payments/primary-selection/README.md) exercises
two independent IndexedDB stores with clock skew, lost updates and changes
during the final copied page. The observer verifies the original history
entry, output and write authorization again after reopening both stores.

## Application source checks

Two source plans run actual application code and its existing source tests:

| Plan | Frozen source | Checked behavior |
| --- | --- | --- |
| `infra/plans/isi4-peerpay-source-regressions.json` | `p2ppsr/peerpay@bbb51f392be985e63780ff3ae1977b86cbf08f6c` | Direct/signable array, typed-array and historical numeric-object payment bytes; legacy BEEF; malformed bytes; integer amounts |
| `infra/plans/isi4-mountaintops-source-regressions.json` | `p2ppsr/mountaintops@73516ccc7e39b2451784167ae21c6979aceb8c66` | Deposit-funded import, stale optional inputs, withheld signing and one explicit send, unfinished-action recovery, retained receipts, free selection and sunset enforcement |

Use Node from `.nvmrc`. Obtain clean source checkouts of those exact revisions;
the component runner requires the plan's exact HTTPS `.git` origin URL. Public
source archives, locks and test fixtures have their original licenses. Each
execution performs a clean `npm ci --ignore-scripts`, runs the complete source
suite and rejects missing named tests, failures, skips and pending assertions.
Source test transaction funding is synthetic; it establishes no controlled
native-wallet funding ancestry or production network behavior.

For each lane, run twice in fresh output directories:

```sh
node bin/tpnil.mjs run-component-qualification infra/plans/isi4-peerpay-source-regressions.json /path/to/peerpay out/peerpay-1 local-operator
node bin/tpnil.mjs verify-component-qualification out/peerpay-1
node bin/tpnil.mjs run-component-qualification infra/plans/isi4-peerpay-source-regressions.json /path/to/peerpay out/peerpay-2 local-operator
node bin/tpnil.mjs verify-component-qualification out/peerpay-2
```

Use the Mountaintops plan and source path for the other lane. Output retains
the source identity, lock digest, pinned runner/verifier inputs, test report,
runtime, timestamps, outcomes and content-addressed objects. Failed source
attempts have their own records. The component replay recomputes process/output
assertions; the pinned source-report verifier checks named tests and complete
passing counts during execution. Replay validates retained evidence rather than
rerunning the application or independently proving the reporter truthful.

The `Payment source regressions` workflow runs both lanes twice on a hosted
Linux worker after relevant changes and retains evidence on failure. It uses
public source and no wallet or service credentials. The existing Foundation
checks validate matrix generation and the report parser's false-acceptance
regressions. Source findings are `INFRASTRUCTURE_QUALIFICATION_ONLY`.

The November 5 baseline retains two clean installs per application with matching
semantic summaries: PeerPay passes 16 tests per repetition and Mountaintops
passes 56. The records are
[PeerPay 1](../journals/component-qualification/2026-11-05/peerpay-source-regressions/repetition-1/record.json),
[PeerPay 2](../journals/component-qualification/2026-11-05/peerpay-source-regressions/repetition-2/record.json),
[Mountaintops 1](../journals/component-qualification/2026-11-05/mountaintops-source-regressions/repetition-1/record.json)
and [Mountaintops 2](../journals/component-qualification/2026-11-05/mountaintops-source-regressions/repetition-2/record.json).
They execute source fixtures on macOS arm64 with Node 24.22.1. The complete
native payment matrix remains unexecuted.

## Next native execution

The first work order should reproduce identity-key receiving in Metanet Client
on Windows 11, first from an admitted BSV Browser and then from the external
sender path if its protocol is supported. Retain the exact publisher artifacts
and actual host discovery, inbox storage, refresh and internalization boundaries
before choosing a root cause or a fix. Pin PeerPay's compiled root as a separate
application fixture. Add Mountaintops deposit/import and returning-user recovery
with the same wallet/platform identities. A fixture wallet or browser viewport
does not satisfy a native Windows or mobile test.

Admission follows [intake](intake.md), [evidence policy](evidence.md) and the
[shared infrastructure policy](shared-device-infrastructure.md). Record complete
costs, deadlines, cancellation and cleanup before device allocation. Retain
unknown costs as unknown. Start with offline source evidence and targeted
failure reproduction, then qualify the smallest affected native configuration.
