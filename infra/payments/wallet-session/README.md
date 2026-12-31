# Wallet-session source fixtures

**LAB_SELF_TEST_ONLY.** This optional [ISI-4 and ISI-8 extension](../../../programs/ISI-4/proposals/wallet-session/0.1.0/README.md) exercises shared BRC-100 effects with the candidate SDK and committed provider helper modules. Wallet state, permissions, transactions, relay and credit ledger are local fixtures. No service, wallet key, real signature or funded transaction is used. ISI-8 asset units, issuance, overlay discovery, native UI, installed artifacts and cross-wallet conformance require separate qualification.

The runner loads exact source revisions and file digests declared in `run.mjs`. Desktop, Peacock and BSV Desktop supply their actual raw-wallet guard helper. Mobile supplies its actual native admission, resolution and context guard helper; the lab supplies the permission wrapper and invokes Mobile’s admission guard at the fixture dispatch boundary. These checks do not execute complete application adapters or native wallets.

## Execute and replay

Use the repository Node version. Build the reviewed SDK from its declared revision before freezing its ESM JavaScript inventory. Retain the trusted build record. The runner requires that source at HEAD, unchanged SDK source and package metadata, the independent compiled inventory digest, and declared provider helper bytes. No dependency installation or network access is performed.

The semantic manifest has `sdk: {source, compiledInventory}` and `providers: {desktop, peacock, mobile, bsv}`, each provider containing `{source, file, sha256, dependencies}`. `manifestPins(compiledInventory)` exports these frozen source pins. Add `repo` to the SDK and each provider only when executing local checkouts. Offline replay accepts a path-free manifest and never reads those optional paths. Both execution and replay reject missing providers and substituted source or dependency pins. Local paths do not appear in the report.

`jsInventory` returns relative ESM JavaScript paths and SHA-256; `hashJson` in `src/json.mjs` calculates the canonical inventory digest. Freeze it independently. A digest identifies bytes; the retained build record establishes their source-to-build relationship.

```sh
node infra/payments/wallet-session/run.mjs MANIFEST.json NEW_REPORT.json
node infra/payments/wallet-session/run.mjs --verify MANIFEST.json REPORT.json
node --test test/wallet-session.test.mjs
```

Reports identify SDK source and compiled inventory, provider source and bytes, Node version, driver bytes, case outcomes, effect counters and ordered traces. Offline verification needs the frozen manifest and identical driver bytes. It rejects missing scenarios, substituted pins, stale compiled inventory, altered traces, wrong-profile effects, extra credits and relabelled unsupported legacy clients. Retain development failures separately from corrections.

### Obtain the provider sources

The helpers are available on public draft branches. These drafts depend on the reviewed SDK API and do not assert published-package, native or release readiness. The runner's immutable revision and byte digest take precedence over a branch's later head.

| Provider | Source branch and review | Frozen revision |
| --- | --- | --- |
| Desktop | [PR #143](https://github.com/p2ppsr/metanet-client-desktop/pull/143), `codex/desktop-wallet-session-1231` | `9989f268e9db0363287260a824914f2c020c7788` |
| Mobile | [PR #152](https://github.com/p2ppsr/metanet-explorer-mobile/pull/152), `codex/mobile-wallet-session-1231` | `098f0e02f1d87b3c9dc47b91a577c73607832a02` |
| Peacock | [PR #67](https://github.com/p2ppsr/peacock-wallet/pull/67), `codex/peacock-wallet-session-1231` | `a76c10540f5008909a6373f43c05886146259cc0` |
| BSV Desktop | [PR #196](https://github.com/bsv-blockchain/bsv-desktop/pull/196), `codex/bsvdesktop-wallet-session-1231` | `96c957957bb52d467f8332c03c768c61b994bf9a` |

Use existing checkouts. Fetch the named review branch from the linked repository, then verify the immutable source bytes without checking out or changing the worktree:

```sh
git -C PROVIDER_CHECKOUT fetch origin REVIEW_BRANCH
git -C PROVIDER_CHECKOUT cat-file -e FROZEN_REVISION
git -C PROVIDER_CHECKOUT show FROZEN_REVISION:SOURCE_FILE | shasum -a 256
```

`providers`, `sourceHashes` and `mobileProtocol` in `run.mjs` declare the source files and expected hashes. Mobile's imported protocol module is checked at the same revision. SDK source `42c3da1d56d0dbdd8889f17014bc44270a83ff9b` is on the [TS Stack wallet-session branch](https://github.com/bsv-blockchain/ts-stack/tree/codex/wallet-session-binding-1231). Build it before freezing the compiled inventory. Initial source fetch and trusted builds are separate preparation; the fixture runner performs neither network access nor installation.

## Expected observations

Each provider has 24 observations: 23 fixture passes and one explicitly unsupported legacy session capability. Send, receive, return and authenticated relay acknowledgement have unchanged controls, a same-chain profile change at the final network read, and a change during approval. Stale effects never reach either profile. Network, permission-manager and epoch changes, including A→B→A, invalidate the session. Each capture dimension changes separately, with the other references retained, and rejection is required at resolution before any raw-wallet guard. Three negative controls deliberately omit the SDK network, epoch or manager comparison and must fail at the corresponding resolution assertion. Origin scheme, port and permission hostname changes cannot reuse the token.

A receive interrupted after credit retains one credit. A fresh binding to the original profile permits acknowledgement after checking that credit and creates no replacement payment. A profile change after credit prevents a return. These fixture-ledger observations are separate from independent storage read-back.

Five minutes is an admission lifetime, not a deadline for an admitted permission prompt or effect result. Reusing a live token does not renew it. A new admission after expiry rejects; an unchanged admitted context may finish. A profile or manager change still prevents a later effect. Ordinary legacy calls remain available. Requesting optional binding returns typed unsupported before effects and never becomes a conformance pass.
