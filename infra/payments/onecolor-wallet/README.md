# Desktop 1Color and EPIC adapter replay

**LAB_SELF_TEST_ONLY.** These cases run two locally selected source adapters with fresh, isolated identities. The laboratory supplies the wallet boundary, storage responses, synthetic funding and a simulated mailbox. No test needs a browser profile, network credentials, wallet secrets, live relay or spendable coins.

| Case | Required observation |
| --- | --- |
| ISI8-WALLET-01 | The first wallet issues 100 and sends 29 to the second wallet. The recipient verifies its output and credits 29 once. The sender retains 71. |
| ISI8-WALLET-02 | The second wallet issues 12 and sends 5 to the first wallet. The recipient verifies its output and credits 5 once. The sender retains 7. |
| ISI8-WALLET-03 | Interrupt the response after the wallet signs. Recover the original handoff and credit it once without requesting another signature. |
| ISI8-WALLET-04 | Drop the first EPIC settlement response after recording it. Reopen, deliver identical bytes and interrupt the credit response after internalization. Reopening the collecting wallet must find exactly one credit. |
| ISI8-WALLET-05 | Repeat with the interruption immediately before credit. Reopening must finish crediting the original receipt exactly once. A warning alone fails recovery. |
| ISI8-WALLET-06 | Run both desktop directions through the permission manager, 1Color module, Toolbox, IndexedDB and recording overlay. After a 29-unit transfer, the recipient must be able to list the units and return 9. The final balances must be 80 and 20. |

For the first two cases, the fixture lists an owned output only after checking
its transaction and recipient. Reopening the same handoff must leave exactly
one credit. A reader can report the same transaction, asset and quantity as
already received without another import. An adapter that relies on storage
deduplication must return the exact rejection raised by the fixture. An
unrelated error or a second success cannot establish idempotence.

## Inputs and execution

Use Node 24.22.1. Prepare two isolated Git checkouts at the exact revisions named in a reviewed local manifest. Each checkout must include the Git object, original lockfile and installed application dependencies. Use the product lockfile with package scripts disabled. The runner checks source bytes and dependency versions. The upgrade lane uses the same adapter files in a separate process with the dependency versions in [package.json](package.json).

Set `ISI8_ADAPTERS` to the absolute path of a private JSON file with `left` and `right` entries. Each entry contains the following fields.

| Fields | Value |
| --- | --- |
| `revision`, `lock` | Full Git commit and SHA-256 of package-lock.json |
| `sdk`, `color`, `templates`, `epic`, `toolbox` | Exact versions of SDK, permission module, templates, invoice library and client |
| `actions`, `invoice`, `chain` | Paths relative to the checkout for the three entry modules |
| `inputs` | List of additional local source paths needed by the modules |

Use a reviewed adapter for each implementation. The actions module exports `issueOrSend`, `receive` and `holdings` for [transfer](transfer.mjs) and [storage](combined.mjs). The invoice module exports `openTerms`, `destination`, `checkPlan` and `connectInvoice` for [collection](invoice.mjs). The chain module exports the test network identity `ttn`. An implementation without a compatible binding remains outside the executed pair. Keep manifests and receipts private.

Run from the repository root. Set the variables to the respective local checkouts and a new private output directory. The storage comparison additionally requires the pinned overlay revision in the TS Stack checkout and an independently reviewed Toolbox client archive with its expected SHA-256.

```sh
export ISI8_ADAPTERS="$PRIVATE/manifest.json"
lane=infra/payments/onecolor-wallet
npm ci --prefix "$lane" --ignore-scripts
npm ci --prefix infra/payments/onecolor --ignore-scripts
node "$lane/run.mjs" "$LEFT" "$RIGHT" "$OUT/adapters.json"
node "$lane/verify.mjs" "$OUT/adapters.json"
node "$lane/combined.mjs" "$LEFT" "$RIGHT" "$STACK" "$ARCHIVE" "$SHA256" "$OUT/storage.json"
node "$lane/verify.mjs" "$OUT/storage.json"
unset ISI8_ADAPTERS
node --test test/onecolor-wallet.test.mjs
```

The [workflow](../../../.github/workflows/onecolor.yml) also checks the installed wallet bindings without any application checkouts. Run `node infra/payments/onecolor-wallet/bindings.mjs "$STACK"` after the two installs to repeat the synthetic 100-unit issuance, transfer of 29 and return of nine. This small check covers the dependency binding and balance changes. Case 06 additionally exercises both adapters in both directions.

Cases 01–03 exercise issuance, transfer, parsing and acceptance with synthetic wallet actions. The fixture checks signatures, verifies the destination independently and enforces one credit per outpoint. Case 03 retains only the transaction after a failed response. It measures whether the adapter can recover the handoff. A transaction ID cannot replace the private derivation data.

Cases 04–05 construct a sealed invoice and a signed payment locally. The payer and recipient independently open the invoice. The fixture initializes the journal **after signing** and reopens the actual delivery and collection controllers. The mailbox compares the original receipt and payment bytes. An acknowledgement failure, wallet credit and successful reconciliation are separate observations. Registration, live discovery, normal password entry, a crash during signing and actual block inclusion require separate evidence.

Case 06 compares the published Wallet Toolbox client 3.1.0 to the supplied archive in both directions. It resolves the shared host against this adapter lock, including Color Permission Module 0.4.1. The separate component control retains its earlier versions. The invoice replay uses EPIC 0.1.2. The overlay and wallet services use recording fixtures. The laboratory supplies local consent, the checkpoint and key access. This path tests wallet storage and permissions processing without qualifying native prompts or vault behavior.

Receipts include versions, driver digests and observed counts. The verifier also recognizes the complete earlier driver and lock combinations from [the initial replay](https://github.com/p2ppsr/interop/tree/7d6c7735e848f3112d808f24f1970f9b0b013536/infra/payments/onecolor-wallet) and rejects combinations of old and current pins. The verifier recomputes verdicts from those observations. A valid receipt can contain failures. These records provide local reproducibility, without attesting a signed distribution build, real balances, or third-party conformance.

### Compare the installed wallet bindings with two candidate packages

The [offline comparison](compare-bindings.mjs) exercises [bindings.mjs](bindings.mjs) twice per dependency set. It first uses the wallet lock with SDK 4.4.0 and Wallet Toolbox client 3.1.0. A second installation replaces only those packages with reviewed local archives. The comparison checks the archive names, versions, SHA-256 digests and dependency declarations before installation. A change to the dependency graph requires separate review.

Use Node 24.22.1 with a populated npm cache for [the wallet lock](package-lock.json), a writable private temporary directory and network access disabled. The runner uses `npm ci --offline --ignore-scripts` in disposable directories. Set `STACK` to a TS Stack checkout containing commit `dccee0c7120e72ceb172d6f2c6d0e6fe20ebfd88` for the pinned [color overlay source](../onecolor/provider.mjs). Set `RECEIPT` to a new private path. Supply trusted version numbers and lowercase SHA-256 digests recorded independently of the archives and receipt.

```sh
compare=infra/payments/onecolor-wallet/compare-bindings.mjs
node "$compare" "$STACK" "$RECEIPT" \
  "$SDK_TGZ" "$SDK_VERSION" "$SDK_SHA256" \
  "$TOOLBOX_TGZ" "$TOOLBOX_VERSION" "$TOOLBOX_SHA256"
node "$compare" --verify "$RECEIPT" \
  "$SDK_VERSION" "$SDK_SHA256" "$TOOLBOX_VERSION" "$TOOLBOX_SHA256"
node --test test/onecolor-compare-bindings.test.mjs
```

Each fresh process issues 100 synthetic units, transfers 29 and returns nine. The receipt records sender and recipient balances after both actions. The verifier recomputes each verdict against the expected pairs `[71, 29]` and `[80, 20]` and checks both lock identities and the driver digests. Missing dependencies, archive mismatches or an interrupted driver stop collection. Preserve the error and use a new output path for a retry.

This `LAB_SELF_TEST_ONLY` comparison covers the local wallet bindings. The application adapters, [five component lanes](../onecolor/release.mjs), production services and signed wallet builds require separate evidence.

### Optional recovery adapters

Each side may add a `recovery` object to its local manifest. Set `path` to a trusted standalone ES module outside the public workspace, `sha256` to its reviewed digest and `imports` to the list of additional, revision-bound application modules it needs. The loader exposes these as `app.recoveryImports[path]`. The local binding runs with the same privileges as the replay. Review the implementation and every transitive input before running it.

- `prepareTransfer({app, wallet, sender, asset, recipient, quantity, provider})` returns `send(invoke)`, optional `beforeSign({transaction, reference})` and `recover({txid, tx})`. Use the pre-sign callback to exercise the application's own custody journal. Recovery must reconstruct the original handoff from its retained intent and signed Atomic BEEF. The recipient independently validates the full code, destination and credit.
- `attachReceiptStore({app, wallet, observe})` connects the application's read path to the controlled store. `observe()` returns the original `txid`, insertion `receipt`, effective `credit` and signed Atomic BEEF `tx`. A break before credit requires a second attempt. A break after credit requires no second internalization. Both outcomes require one effective credit, one deposit and no new signature.

Without these hooks the fixture exercises the adapter's default APIs. A lost transfer code or an unresolved pre-credit interruption remains visible in the result.

## Transfer and invoice observations

**LAB_SELF_TEST_ONLY.** The [paired verifier](transfer-invoice.mjs) checks
a fixed-supply transfer followed by an invoice payment in the opposite
direction. The original recipient must recognize the first receipt after
spending its output. Correct balances alone cannot establish that outcome.
This supplement adds no scored vectors.

Run the [synthetic tests](../../../test/onecolor-transfer-invoice.test.mjs)
from the repository root. They need only Node.js.

```sh
node --test test/onecolor-transfer-invoice.test.mjs
```

For recorded observations, freeze the profile before the exercise. The
profile specifies the three source revisions, dependency versions, supply,
transfer amount and payment amount. All three amounts are positive integers.
Each transfer and payment must leave positive change. The test file gives
a complete example of the profile and observations.

An adapter records two fresh trials in one JSON array. The left wallet
issues first and the right wallet issues second. Each trial supplies the
issuance, transfer, invoice marker and payment transaction identifiers.
The observer records actual balances, wallet import counts, payment
submissions, settlement, input outpoints and both overlay answer sets.
The sender keeps transfer output one. The recipient spends transfer output
zero and marker output zero. Payment output zero pays the invoice and
output one holds the remaining units.

```sh
node infra/payments/onecolor-wallet/transfer-invoice.mjs "$PROFILE" "$OBSERVATIONS"
```

A valid trial with an unresolved prior receipt receives a FAIL verdict
even if the final balance is correct. The command prints both verdicts and
exits unsuccessfully if either recipient fails. A malformed observation or inconsistent
transaction history fails verification. External observers remain responsible
for signature, transaction, provenance and execution evidence. This checker
cannot establish those facts from a summary.
