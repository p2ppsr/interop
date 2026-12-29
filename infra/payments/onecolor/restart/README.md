# Recover an issuance after reopening the wallet

**LAB_SELF_TEST_ONLY** · [ISI-8 V010](../../../../programs/ISI-8/0.1.0/README.md) · [Retained observation](observation.json)

The existing [component replay](../README.md) reopens the permission module. This supplement closes the Toolbox IndexedDB connection, the SQLite journal and the SQLite provider index. It opens fresh database handles and reconstructs the wallet, manager and Color Permission Module before each retry. The synthetic wallet identity, simulated chain and IndexedDB implementation remain in the same process.

| Interruption | Evidence before recovery | Evidence after recovery |
| --- | --- | --- |
| The provider lacks the independently retained funding transaction. | Initial submission and another attempt after reopening both fail. The original transaction stays pending with zero units available. | Restore only the trusted parent. Concurrent retries submit the same signed bytes once. One wallet output holds 100 units. |
| The successful provider reply is lost. | The provider has one admission and the wallet still has zero units. | Reopening and retrying reconcile the stored admission without another submission. One wallet output holds 100 units. |

Both cases passed twice with fresh identities. A final reopen and retry preserved the original outpoint and balance. Each case recorded one approval, one wallet creation call, one effective credit and zero broadcast requests. The provider validates the spend against independent funding. The lab retains transaction identifiers and proof digests, excluding key material and signed bytes. This fixture covers local recovery. It does not simulate an OS restart, production service availability or a mined transaction.

The [updated pair](../observations/registry-3.1.0/restart.json) passed both cases twice. The [release replay](../README.md#wallet-toolbox-310-and-color-permission-module-041) exercises the same faults with the current pinned packages. Use `--current` after the archive directory for this runner alone.

## Replay

From the repository root with the pinned Node version, set `OUT` to a new evidence directory. The runner checks all three archive digests against the [prior release pins](../observations/release-profiles.json) before executing any package. Use a separate output file for each run.

```sh
lane=infra/payments/onecolor
mkdir -p "$OUT/archives"
npm ci --ignore-scripts --prefix "$lane"
npm pack --ignore-scripts --silent --pack-destination "$OUT/archives" \
  @bsv/wallet-toolbox-client@3.0.2 @bsv/color-permission-module@0.4.0 @bsv/overlay-topics@2.1.0
node "$lane/restart/run.mjs" "$OUT/restart.json" "$OUT/archives"
node "$lane/restart/verify.mjs" "$OUT/restart.json"
node --test test/onecolor-restart.test.mjs
```

The verifier works offline on the saved record without installing the wallet packages. It checks the driver fingerprint, exact release pins, independent transaction identities, ordered admissions, signed-byte continuity, balances and call counts. Re-execute the fixture to observe behavior independently.
