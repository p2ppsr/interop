# Retry a 1Color transfer after funding the base wallet

**LAB_SELF_TEST_ONLY** · [ISI-8](../../../../programs/ISI-8/0.1.0/README.md) · [Component setup](../README.md) · [Baseline](observation.json) · [Updated pair](../observations/registry-3.1.0/fees.json)

A recipient holds 17 of 100 units and tries to return them. The wallet has the token carrier but lacks the separate BSV funding needed to construct the return. After a definitive refusal and a base deposit, an explicit retry should use the original outpoint once. A lost reply leaves the creation outcome unknown.

The lab uses the released permission manager, color module, Toolbox wallet and IndexedDB adapter. A local SQLite provider validates inputs, admits signed transactions and records the child spending each token. The only deferred receipt is the base deposit. Fresh synthetic wallets run each case twice. Fetch is disabled. Recorded posts go only to the fixture. This covers component behavior in one wallet session. Native application recovery and real network propagation require separate evidence.

The [release replay](../README.md#wallet-toolbox-310-and-color-permission-module-041) on Toolbox client 3.1.0 and Color Permission Module 0.4.1 passed all eight cases. The recipient returned 17 units once after funding. A concurrent transfer of another asset completed independently. An ambiguous request or a lost signable reply produced no replacement spend.

| Case | Acceptance condition | Toolbox 3.0.2 and Color Permission Module 0.4.0 |
| --- | --- | --- |
| Insufficient fees | After `WERR_INSUFFICIENT_FUNDS` and a deposit, the same input returns 17 exactly once. | **FAIL × 2**. The retry stops before wallet creation with 17 still available. |
| Concurrent transfer | An unrelated asset stays reserved, completes once and leaves the refused input available to retry. | **FAIL × 2**. The independent transfer completes once. The refused input remains excluded. |
| Unknown creation result | Suppress another creation when the caller receives no definite result, even if the input still appears available. | **PASS × 2**. One call, no signature, no spend. |
| Lost signable reply | Drop a real signable result after wallet reservation. Prevent a second creation. | **PASS × 2**. The wallet reserves the input. The provider still shows it unspent. |

A successful return needs matching caller and signer transaction IDs, a provider spend of the original outpoint, final balances of 100 and zero, and no further claim on the same input. A verified report can contain failed observations. Review the derived counts separately from the command status.

## Reproduce

Use the repository Node version from the project root. Set `OUT` to a new directory. Reading the retained receipt needs no dependency installation.

```sh
lane=infra/payments/onecolor
node "$lane/fees/verify.mjs" "$lane/fees/observation.json"
mkdir -p "$OUT/packages"
npm ci --prefix "$lane" --ignore-scripts
npm pack --ignore-scripts --silent --pack-destination "$OUT/packages" \
  @bsv/wallet-toolbox-client@3.0.2 @bsv/color-permission-module@0.4.0 @bsv/overlay-topics@2.1.0
node "$lane/fees/run.mjs" "$OUT/released.json" "$OUT/packages"
node "$lane/fees/verify.mjs" "$OUT/released.json"
```

For a reviewed package pair, supply the client and color archives with independently trusted SHA-256 digests. The overlay, SDK and templates remain pinned. The second verifier accepts only the specified package digests. Retain the source revisions and build provenance separately.

```sh
node "$lane/fees/run.mjs" "$OUT/candidate.json" "$OUT/packages" \
  "$CLIENT_PACK" "$CLIENT_SHA256" "$COLOR_PACK" "$COLOR_SHA256"
node "$lane/fees/verify.mjs" "$OUT/candidate.json" "$CLIENT_SHA256" "$COLOR_SHA256"
```
