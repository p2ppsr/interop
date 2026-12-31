# Wallet-session source fixtures

**LAB_SELF_TEST_ONLY.** This optional [ISI-4 and ISI-8 extension](../../../programs/ISI-4/proposals/wallet-session/0.1.0/README.md) exercises shared BRC-100 effects with the candidate SDK and committed provider helper modules. Wallet state, permissions, transactions, relay and credit ledger are local fixtures. No service, wallet key, real signature or funded transaction is used. ISI-8 asset units, issuance, overlay discovery, native UI, installed artifacts and cross-wallet conformance require separate qualification.

The runner loads exact source revisions and file digests declared in `run.mjs`. Desktop, Peacock and BSV Desktop supply their actual raw-wallet guard helper. Mobile supplies its actual native admission, resolution and context guard helper; the lab supplies the permission wrapper and invokes Mobile’s admission guard at the fixture dispatch boundary. These checks do not execute complete application adapters or native wallets.

## Execute and replay

Use the repository Node version. Build the reviewed SDK from its declared revision before freezing its ESM JavaScript inventory. Retain the trusted build record. The runner requires that source at HEAD, unchanged SDK source and package metadata, the independent compiled inventory digest, and declared provider helper bytes. No dependency installation or network access is performed.

The operator manifest has `sdk: {repo, source, compiledInventory}` and `providers: {desktop, peacock, mobile, bsv}`, each provider containing `{repo, sha256}`. Use exact local checkout paths and independently recorded lowercase digests. Local paths do not appear in the output report. `jsInventory` returns relative ESM JavaScript paths and SHA-256; `hashJson` in `src/json.mjs` calculates the canonical inventory digest. Freeze it independently. A digest identifies bytes; the retained build record establishes their source-to-build relationship.

```sh
node infra/payments/wallet-session/run.mjs MANIFEST.json NEW_REPORT.json
node infra/payments/wallet-session/run.mjs --verify MANIFEST.json REPORT.json
node --test test/wallet-session.test.mjs
```

Reports identify SDK source and compiled inventory, provider source and bytes, Node version, driver bytes, case outcomes, effect counters and ordered traces. Offline verification needs the frozen manifest and identical driver bytes. It rejects missing scenarios, substituted pins, stale compiled inventory, altered traces, wrong-profile effects, extra credits and relabelled unsupported legacy clients. Retain development failures separately from corrections.

## Expected observations

Each provider has 23 observations: 22 fixture passes and one explicitly unsupported legacy session capability. Send, receive, return and authenticated relay acknowledgement have unchanged controls, a same-chain profile change at the final network read, and a change during approval. Stale effects never reach either profile. Network, permission-manager and epoch changes, including A→B→A, invalidate the session. Origin scheme, port and permission hostname changes cannot reuse the token.

A receive interrupted after credit retains one credit. A fresh binding to the original profile permits acknowledgement after checking that credit and creates no replacement payment. A profile change after credit prevents a return. These fixture-ledger observations are separate from independent storage read-back.

Five minutes is an admission lifetime, not a deadline for an admitted permission prompt or effect result. Reusing a live token does not renew it. A new admission after expiry rejects; an unchanged admitted context may finish. A profile or manager change still prevents a later effect. Ordinary legacy calls remain available. Requesting optional binding returns typed unsupported before effects and never becomes a conformance pass.
