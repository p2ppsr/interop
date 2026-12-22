# Does the selected primary survive reopening?

**LAB_SELF_TEST_ONLY.** The replay exercises the legacy IndexedDB path used
by wallet clients. A successful switch requires agreement between both
stored user records and the manager's write authorization. The test closes
both providers, constructs fresh instances on the same databases and checks
all three facts again.

## Results on 2026-12-22

| Wallet Toolbox client | PASS | FAIL | BLOCKED |
| --- | ---: | ---: | ---: |
| [Published 2.18.2](observations/2026-12-22/published.json) | 2 | 14 | 0 |
| [First provisional pack](observations/2026-12-22/first.json) | 12 | 4 | 0 |
| [Revised provisional pack](observations/2026-12-22/candidate.json) | 16 | 0 | 0 |

Both provisional artifacts come from [TS Stack #1978](https://github.com/bsv-blockchain/ts-stack/pull/1978).
The observations record the exact SHA-256 for each pack. The [first source](https://github.com/bsv-blockchain/ts-stack/commit/0510c0ece16bae4ffbb2945465a48515f345f510)
and the [revised source](https://github.com/bsv-blockchain/ts-stack/commit/baaa86c9dced7b0cbeb491d419d527d885c519eb)
run with the same SDK 4.2.2, driver, dependencies and verifier.

Eight cases run twice with fresh databases. The backup's user timestamp
is 60 seconds ahead. On the published client, selecting the backup reports
success while its own user row still points to the original location.
Reopening then disables writes. The first pack handles that stale row but
can select the destination when the source drops a write or changes during
the copy. The revised pack rechecks the source.

| Condition | Required result |
| --- | --- |
| Existing primary is already selected | No provider selection write. |
| Backup clock is ahead | Agreement on the backup before and after reopening, followed by a successful switch back. |
| Backup acknowledges without persisting | Refuse the switch and block writes until a fresh manager reconciles both locations. |
| Independent choice before switch or before reselecting the existing primary | Refuse either request without touching the other choice. |
| Independent choice on backup after final copied page | Preserve its selection and refuse authorization. |
| Original store acknowledges without persisting | Decline to promote the backup. The original store remains primary in both copies. |
| Independent choice on source after final copied page | Preserve that choice, leave the backup unchanged and refuse authorization. |

The observer directly checks each database for one synthetic history entry,
one matching 10,009-sat output marked spendable and zero commission rows.
No wallet sends or network requests are needed. `fake-indexeddb` supplies
the in-memory database API to two real `StorageIdb` providers and a real
`WalletStorageManager`. An inert endpoint identifies the second provider.
This scope excludes real RPC transport, disk crashes, native applications,
chain spendability and distributed atomicity. A reproduced failure can show
a mechanism without determining the cause of any individual report.

## Replay from the lab root

Use the repository Node version and a fresh output directory.

```sh
lane=infra/payments/primary-selection
mkdir -p out
run=$(mktemp -d out/selection.XXXXXX)
npm ci --prefix "$lane" --ignore-scripts
node "$lane/run.mjs" "$run/published.json"
node --test test/payment-primary-selection.test.mjs
```

For a trusted pack of `@bsv/wallet-toolbox-client`, set `PACK` to its
local tarball and `SHA256` to the independently recorded digest. Run

```sh
node "$lane/run.mjs" "$run/provisional.json" "$PACK" "$SHA256"
```

[CI](../../../.github/workflows/payment-source-regressions.yml) replays the
published client. The runner retains every attempt before checking the
[frozen observations](verify.mjs). A successful replay can contain FAIL
outcomes. A changed selection, authorization or expected outcome requires review.
