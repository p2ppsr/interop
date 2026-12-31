# ISI-8 · 1Color wallets and overlay services

**Draft 0.1.0** · Profile `onecolor` · [Catalog](catalog.json) · [Coverage](coverage.json) · [Implementation status](../../../docs/implementation-status.md)

Can a recipient discover the right asset, accept it once, use it, and recover the same payment after interruption? ISI-8 follows token units separately from carrier satoshis, authority, historical membership and current spendability. It applies to each ordered pair of wallets and each configured service route.

## Scope

The [pinned BRC-207](https://github.com/bsv-blockchain/BRCs/blob/c2cfa5d78d4588fa4c794025eb9de0185af3fee9/wallet/0207.md) defines the wallet and overlay boundary. It covers BRC-161 JSON and BRC-162 binary assets. EPIC invoice recovery is an application exercise. [ISI-7](../../ISI-7/0.1.0/README.md) owns EPIC registration, verification and certification. ISI-8 does not change other wallet acceptance criteria.

| Vectors | Witness | Decision |
| --- | --- | --- |
| V001–V006 | Two fresh identities, a signed issuance and transfers, independent input execution and two service indexes | Observe 100 units become 71 and 29. A retry retains one credit. A return of nine leaves 80 and 20. |
| V007–V009 | Appendix B.1–B.2, legacy output index one, two separately routed assets | Check value conservation, burns, authority operations, full and scoped receipts and canonical identifiers. |
| V010 | Shared discovery succeeds while per-asset evidence is absent | Observe zero spendable units, reopen the module and recover the original issuance once after restoration. |
| V011–V016 | Two desktop adapter directions, an interrupted handoff and two invoice failure points | Separate delivery, effective wallet credit and acknowledgement. Count the original transfer once. |
| V017–V018 | Plan labels, wire protocol ID, inventory, authority and balance reads | Refuse malformed plans. Mint 12, burn 12 and retire the capability. |
| V019–V020 | Composable signatures, non-final transactions and required processing profiles | Exercise four public signature scopes, refusal, plain noSend, BRC-177 and a required-profile handler. Non-final processing remains unsupported in this module. |
| V021–V022 | Mature receipt with compact chain evidence, and a credit already spent before journal cleanup | Require independent membership. A retry preserves the spent state and original transfer. |

The [component runner](../../../infra/payments/onecolor/README.md) and [desktop replay](../../../infra/payments/onecolor-wallet/README.md) use synthetic local funding. The coverage map assigns every numbered example A.01–A.159, B01–B45 and C01–C56 to its leading vector. A.0, A.141a and the C.0/C.3 reference material supply setup or wire examples. A partial group records related observations only. An unsupported capability is a declared limit of the pinned implementation. A blocked group needs an additional host, processor, profile or evidence source. No group count represents a pass rate.

The [BSV Browser source tests](../../../infra/payments/onecolor-browser/README.md) configure the optional Expo Mandala module for token receipt checks. Browser 1.8.1 supplies no Mandala endpoints in the app, so the live module is disabled. The replay covers two dependency sets and leaves native delivery and cross-wallet acceptance unverified.

The [additional archive runs](../../../infra/payments/onecolor/README.md#optional-profile-signature-and-invoice-funding-observations) cover portions of V014, V019 and V020 beyond the original component map. They keep the eight static A.141a scripts separate from a synthetic live processing profile. Neither result completes the blocked processor or revision-profile groups.

The optional [wallet-session extension](../../ISI-4/proposals/wallet-session/0.1.0/README.md) registers profile-change and admission-lifetime scenarios for ISI-4 and ISI-8 clients. Its executable source helpers exercise shared BRC-100 effects only; they provide no token, overlay or native acceptance result.

## Conditions for scored execution

1. Admit the exact binaries, platform, source or archive digests, configured trust policy, handlers, service identities and execution environment under [governance](../../../GOVERNANCE.md). Build an inventory of declared wallet roles and execute both directions. Retain a reason for each unsupported capability. Missing artifacts or unavailable devices remain blocked.
2. Use independently verified funding ancestry and distinct controlled identities. Authenticate discovery routes, BEEF and provider provenance at a recorded height. Preserve registration, withdrawal, disagreement, stale views and reorganization history. Validate each signature and source before changing the spendable set.
3. Record the original signed transaction and receipt in protected storage before injecting interruption. Observe wallet inventory, consent, change, exact balances and independent membership before and after replay. Recovery requires one original outcome. Preventing duplicates while leaving an uncredited transfer unresolved fails recovery.
4. Repeat with fresh state and retain failures and blocked cells alongside the later evidence. Bind separate sender, receiver, service and independent collector observations to the same run, asset, action and transaction. Keep keys and remittance material outside shared reports.

The catalog references [ITCVE-1 4.8.0](../../../itcves/ITCVE-1/4.8.0/profile.json) as the integration baseline. The existing environment does not admit an ISI-8 SUT lane. Every catalog entry has `executable: false` until that admission and independent evidence collection exist.
