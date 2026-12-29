# 1Color wallet and service replay

**LAB_SELF_TEST_ONLY** · [ISI-8](../../../programs/ISI-8/0.1.0/README.md) · [Desktop cases](../onecolor-wallet/README.md)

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
