# Wallet-session binding across profile changes

**Proposed optional ISI-4 and ISI-8 extension, version 0.1.0.** A caller chooses a wallet identity and network before a payment or authenticated message. The extension asks whether those remain the dispatch target when the user changes profile during the last network read or permission decision. It adds no requirement to historical catalogs or standards.

The [executable source fixtures](../../../../../infra/payments/wallet-session/README.md) cover shared BRC-100 effects and register the [five vectors](profile.json) for later admitted client and provider runs. Current execution has the claim `LAB_SELF_TEST_ONLY`. Complete native adapters, customer journeys, independent credit read-back, real funding and ISI-8 token/overlay behavior remain outside these fixtures. Missing native artifacts or evidence remain blocked in a future scored run. A missing optional session API is explicitly unsupported.

| ID | Scenario and acceptance |
| --- | --- |
| SES-01 | For send, receive, return and authenticated relay acknowledgement, switch A→B on the same chain after the last network read or during approval. No effect reaches B and no stale A effect dispatches. Unchanged controls execute once. |
| SES-02 | Change only the network, concrete permission manager or profile epoch per case. Restore the original wallet and manager after A→B→A while retaining the advanced epoch. Require rejection at resolution before effect guards. Bind the exact transport scheme, host and port separately from the canonical permission hostname. |
| SES-03 | Lose a receive response after credit and change profile. Preserve one original credit, send no replacement, and acknowledge only after original-profile rebind and credit verification. Changing profile between credit and return prevents the return. |
| SES-04 | Reuse a token without renewing its five-minute admission lifetime. Refuse a fresh admission after expiry. An already admitted unchanged context may finish a delayed permission or raw effect result; a context change still prevents the next effect. |
| SES-05 | Keep ordinary calls working for a legacy provider. Requesting optional binding fails as typed unsupported before effects and is reported separately from passing binding support. |

For admitted execution, freeze caller, provider artifacts, SDK, identity, network and epoch policy, transport origin, permission manager, fixture ancestry, observer and fault schedule. Use isolated identities and controlled services, retain every failed or blocked attempt, and collect both directions. TTN and testnet share a protocol network name, so their distinct environment checkpoint must be bound separately. This source fixture supplies no such environment or native admission.

The [implementation register](../../../../../docs/implementation-status.md) records the current scope. The [ISI-8 profile](../../../../ISI-8/0.1.0/README.md) keeps token and overlay acceptance separate.
