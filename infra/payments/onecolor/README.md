# 1Color wallet and service replay

**LAB_SELF_TEST_ONLY** · [ISI-8](../../../programs/ISI-8/0.1.0/README.md) · [Desktop cases](../onecolor-wallet/README.md) · [Signed discovery withdrawals](discovery/README.md)

## Run

Use the Node release in the repository's `.nvmrc`. Set `STACK` to a local TS Stack checkout containing [the two source commits](https://github.com/bsv-blockchain/ts-stack/pull/1991/commits). Set `OUT` to a new private evidence directory. Run from the repository root.

```sh
lane=infra/payments/onecolor
mkdir -p "$OUT"
npm ci --prefix "$lane" --ignore-scripts
node "$lane/run.mjs" "$OUT/prior.json" --repo "$STACK" --prior
node "$lane/run.mjs" "$OUT/current.json" --repo "$STACK"
node "$lane/verify.mjs" "$OUT/prior.json"
node "$lane/verify.mjs" "$OUT/current.json"
```

The source driver reads one TypeScript file from the specified Git object and matches SHA-256 before stripping types and resolving the two imports. The prior revision is `a9ac0034` and the comparison is `dccee0c7`. The [workflow](../../../.github/workflows/onecolor.yml) fetches the two pinned commits. A run repeats every probe twice and creates a new file. Preserve previous attempts.

For the actual package lane, use reviewed local tarballs and digests acquired independently of the files being checked. The runner validates each archive digest and loads its package root import. Only trusted archives may execute. No installation hooks run. The same lockfile supplies runtime dependencies. Omit either optional override to keep the pinned registry implementation.

```sh
node "$lane/run.mjs" "$OUT/packed.json" \
  --tarball "$TOPICS_PACK" "$TOPICS_SHA256" \
  --toolbox "$CLIENT_PACK" "$CLIENT_SHA256" \
  --color "$COLOR_PACK" "$COLOR_SHA256"
node "$lane/verify.mjs" "$OUT/packed.json"
```

The optional `--toolbox` and `--color` flags also work in source mode. The desktop adapter lane pins EPIC separately and requires both application checkouts. It runs independently from this component lane.

## Evidence boundary

- [wallet.mjs](wallet.mjs) drives the real permission manager, color module, Toolbox client, IndexedDB storage and wire processor. Synthetic roots anchor signed transactions. Local services record chain requests, the runner rejects fetches and no public broadcast endpoint is configured.
- [provider.mjs](provider.mjs) exercises the actual admission, query and answer exports. The lab supplies the SQLite transaction, independent input script execution, parent check, idempotent receipt and rollback. Fixture persistence and policy are distinct from the exports being tested. [lifecycle.mjs](lifecycle.mjs) compares two local indexes with explicit allowlisting, freshness, withdrawal and disagreement. This models service state. It does not exercise SLAP publication, real network partitions or mined reorganizations.
- [accounting.mjs](accounting.mjs) checks pure transitions and refusal boundaries separately from the signed wallet path. The twenty B.1 cases compare the provider's admitted result with the intended transition. Five deliberately invalid transitions must remain incomplete. A valid subset of a mixed transaction does not authorize the entire wallet action. B.2 checks nine authority operation sets.
- [verify.mjs](verify.mjs) rechecks fixture hashes, package pins, evidence structure, fresh transaction identities, outcome derivation and repeat counts. SHA-256 establishes consistency with retained bytes. Independent review of the artifacts and a repeat run establish provenance. The verifier does not attest native wallets or third-party services.

PASS, FAIL and BLOCKED are observations. An accepted internalization with an unreadable script fails receipt visibility and blocks the dependent return. A rejected malformed proof with unchanged custody passes its refusal check. A discovered deployment with no per-asset evidence must remain unavailable after reopening. The pinned registry controls retain failures so that replacing a dependency has a measurable before and after.

## Retained synthetic runs

The [observations](observations) bind the exact source or archive hash, dependency lock, driver and policy files. These are development builds. Their manifest versions may match a registry control. Use the digest to distinguish them. Each column counts 14 probes repeated twice. The [settlement probes](settlement.mjs) independently exercise a confirmed transaction without input sources, invalid proof and membership cases, and an interrupted journal write after credit followed by a spend.

| Layer | PASS | FAIL | BLOCKED | Observed difference |
| --- | ---: | ---: | ---: | --- |
| [Prior overlay](observations/prior.json) | 10 | 14 | 4 | Split submissions fail. Zero-value JSON and unknown spent status reach admission or lookup. |
| [Updated overlay](observations/current.json) | 16 | 8 | 4 | Scope, amount and lookup checks agree. IndexedDB still omits the received script. |
| [Updated storage](observations/provisional.json) | 22 | 4 | 2 | A recipient can read and spend the received value and authority. |
| [Initial deployment recovery](observations/prior-cpm.json) | 22 | 4 | 2 | A current answer can still credit an issuance without its history. |
| [Reconciled retries](observations/prior-retry.json) | 24 | 4 | 0 | A lost reply can cause three identical submissions. An interrupted completion after spending remains unresolved. |
| [Deployment recovery only](observations/deployment-only.json) | 26 | 2 | 0 | Spent state survives the interrupted completion. A compact proven receipt still fails. |
| [Proven receipt handling only](observations/proven-only.json) | 24 | 2 | 2 | The mature receipt works, with no deployment retry mechanism. |
| [Combined archives](observations/combined.json) | 28 | 0 | 0 | The lost reply uses one original submission. All component probes pass. |

The [desktop source replay](../onecolor-wallet/README.md) has separate private inputs and outcomes. Its cases, native acceptance and unevaluated profile groups are excluded from these counts.

## Wallet Toolbox 3.1.0 and Color Permission Module 0.4.1

The [release replay](release.mjs) checks a single [package set](release-pins.mjs) in five independent Node processes. The lab pins the SDK and templates through the component lock. It checks each imported archive by SHA-256 before execution and verifies that each receipt names the expected versions and digests. All cases use synthetic funding. Counts include two repetitions.

| Laboratory self-test | PASS | FAIL | BLOCKED |
| --- | ---: | ---: | ---: |
| [Component admission, custody and return](observations/registry-3.1.0/component.json) | 28 | 0 | 0 |
| [Profile and signature](observations/registry-3.1.0/profiles.json) | 4 | 0 | 0 |
| [EPIC funding](observations/registry-3.1.0/funding.json) | 4 | 0 | 0 |
| [Restart and recovery](observations/registry-3.1.0/restart.json) | 4 | 0 | 0 |
| [Fee refusal and lost replies](observations/registry-3.1.0/fees.json) | 8 | 0 | 0 |

The [previous fee run](fees/observation.json) failed four of eight attempts. The updated pair permits an explicit retry after a definitive funding refusal and retains a reservation when the outcome is uncertain. The transfer of 29 of 100 units and the return of nine left balances of 80 and 20. These results cover controlled components. Signed applications, external overlay availability and live settlement require separate evidence.

From the repository root, verify retained records offline or create a fresh directory and repeat the matrix with Node 24.22.1. The [CI workflow](../../../.github/workflows/onecolor.yml) retains both the baseline cases and the full release replay. A valid report can contain failed observations. Read the counts for each lane.

```sh
lane=infra/payments/onecolor
node "$lane/release.mjs" --verify "$lane/observations/registry-3.1.0"
node --test test/onecolor-release.test.mjs

npm ci --ignore-scripts --prefix "$lane"
npm ci --ignore-scripts --prefix infra/payments/onecolor-wallet
mkdir -p out
run=$(mktemp -d out/isi8.XXXXXX)
npm pack --ignore-scripts --silent --pack-destination "$run" \
  @bsv/wallet-toolbox-client@3.1.0 @bsv/color-permission-module@0.4.1 \
  @bsv/overlay-topics@2.1.0 @bsv/epic@0.1.2
node "$lane/release.mjs" "$run" "$run/receipts"
node "$lane/release.mjs" --verify "$run/receipts"
```

## Earlier released package observations

The npm archives for overlay topics 2.1.0, Wallet Toolbox client 3.0.2 and Color Permission Module 0.4.0 passed all 28 component checks in [run 1](observations/release-component-1.json) and [run 2](observations/release-component-2.json), each with fresh synthetic transactions. The same archives passed [four profile and signature checks](observations/release-profiles.json) and [four EPIC 0.1.2 funding checks](observations/release-funding.json). Each receipt retains the exact archive SHA-256 values and its original harness identity. These are laboratory self-tests. Desktop source receipts remain separate.

Run the following commands from the repository root to recompute the observations and compare their release pins. The original harness and its dependency locks are available at [7d6c773](https://github.com/p2ppsr/interop/tree/7d6c7735e848f3112d808f24f1970f9b0b013536/infra/payments).

```sh
lane=infra/payments/onecolor
node "$lane/verify.mjs" "$lane/observations/release-component-1.json"
node "$lane/verify.mjs" "$lane/observations/release-component-2.json"
node "$lane/verify-extra.mjs" "$lane/observations/release-profiles.json"
node "$lane/verify-extra.mjs" "$lane/observations/release-funding.json"
node --test test/onecolor.test.mjs
```

The [V010 restart supplement](restart/README.md) closes the wallet and provider databases, then retries the original signed issuance with missing ancestry and after a lost overlay reply.

The [fee retry supplement](fees/README.md) isolates a definitive pre-sign funding refusal from an unknown creation result. It tests returning the same units with and without a concurrent transfer.

## Optional profile, signature and invoice funding observations

Use the three independently verified archives together. The EPIC command uses the adjacent adapter lockfile for runtime dependencies. It does not need source checkouts or private bindings. Keep the SDK and templates on the same module instance across package boundaries. Both commands use new output paths and execute two fresh repetitions.

```sh
node "$lane/run-extra.mjs" "$OUT/profiles.json" \
  --tarball "$TOPICS_PACK" "$TOPICS_SHA256" \
  --toolbox "$CLIENT_PACK" "$CLIENT_SHA256" \
  --color "$COLOR_PACK" "$COLOR_SHA256"
node "$lane/verify-extra.mjs" "$OUT/profiles.json"

npm ci --ignore-scripts --prefix infra/payments/onecolor-wallet
node "$lane/run-epic.mjs" "$OUT/funding.json" \
  --epic "$EPIC_PACK" "$EPIC_SHA256" \
  --tarball "$TOPICS_PACK" "$TOPICS_SHA256" \
  --toolbox "$CLIENT_PACK" "$CLIENT_SHA256" \
  --color "$COLOR_PACK" "$COLOR_SHA256"
node "$lane/verify-extra.mjs" "$OUT/funding.json"
```

The [staged component run](observations/staged.json) used overlay topics 2.1.0, Toolbox client 3.0.2 and color module 0.4.0. All 28 observations passed. These separate checks use the same three archives.

- [V019 and V020](observations/profiles.json) passed both journeys twice. [profiles.mjs](profiles.mjs) reads the eight static [A.141a](https://github.com/bsv-blockchain/BRCs/blob/c2cfa5d78d4588fa4c794025eb9de0185af3fee9/wallet/0207.md#L9352-L9381) scripts. A separate issuer creates a live synthetic asset with an independent required-profile handler. It checks unrecognized profiles, versions and parameters, pending credit, refusal before admission, one explicit handover approval for 29 units and 71 pending change. Only the host submits the signed handover. Reopening and repeating settlement leaves 71 available and zero pending.
- The manager advertises the capability only while enabled. A declined signature with `seekPermission: false` stays declined. Four accepted scopes cover ALL and SINGLE with and without ANYONECANPAY. An independent script evaluator checks each signature on a distinct proposal. No proposal is submitted. The ordinary BRC-177 handoff submits its revocation anchor locally and leaves delivery to the receiver. Generic action-label and spending prompts are disabled to isolate color consent.
- [V014 funding control](observations/prior-funding.json) reproduced four failures with EPIC 0.1.1. A directly issued token was overlooked, and an ordinary incoming transfer failed on encrypted custody metadata. [EPIC 0.1.2](observations/funding.json) passed all four attempts. [epic.mjs](epic.mjs) creates a native one-satoshi carrier with 100 units through the permission manager. It calls `walletColorFunding` through the app interface and raw host, refuses unavailable inputs at selection and preflight, executes the approved scripts, checks the independent overlay for 35 paid and 65 returned, and rejects spent inputs. This covers funding independently of invoice settlement or crash recovery.

These optional checks extend the original component coverage map. A full revision profile, BRC-209, protected processors, and non-final bids remain outside the exercised capabilities. The profile-aware reader alone grants no spending authority. The independent local handler checks its own profile. It does not implement every example profile in the standard. None of the unscored checks changes wallet admission.
