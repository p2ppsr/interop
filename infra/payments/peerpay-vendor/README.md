# PeerPay envelope and message ID repair control

**LAB_SELF_TEST_ONLY.** The [original test](../peerpay-notice/README.md) records
two failures in each repetition with the unchanged HandCash Desktop routines.
This separate [observation](observation.json) changes only the Rust handling of
payment notices. The same TS package, SDK, synthetic identities, ID validation
and loopback relay apply. Both directions passed twice.

| Direction | Change under test | Independent observation |
| --- | --- | --- |
| TS to Rust | Open a BRC-2 envelope using the authenticated sender, protocol `[1, "messagebox"]` and key ID `"1"`. Keep the signed primary format. | The Rust holder signs a child of output 0, and the TS verifier evaluates the spend. Wrong parties, altered ciphertext, ambiguous envelopes, plaintext and conflicting derivations fail before acknowledgement. |
| Rust to TS | Supply a stable ID per sender, recipient, original outpoint and inbox. Retain the signed primary message and encrypt the secondary PeerPay body. | A second serialization with fresh ciphertext retains each ID. The relay rejects both duplicated posts. The TS wallet fixture validates and spends output 1, credits once and acknowledges the payment box only. |

The [repair](payment.rs) uses the vendor serializer and vendor libraries from
[673c531](https://github.com/HandCash/HANDCASH-DESKTOP/commit/673c531717245c6e1b78a3f1bfcd883ca11c9f4c).
The recorded run pairs it with [TS Stack d372e0d](https://github.com/bsv-blockchain/ts-stack/commit/d372e0dac7c3aee5841974e343f9938cfa20a3d9).
The [repeat on 2d5846c](single-attempt.json) uses the same Rust binary
and the later TS client with a single fallback. Both directions again passed
twice. Each base observation retains its four failures. The extra observations
are separate and use a different probe binary.

## Replay locally

Use the [notice prerequisites](../peerpay-notice/README.md#reproduce)
and Python 3. Set `PACK` to the exact packed TS client recorded in the base
observation. Use an empty output directory. From the repository root run

```sh
lane=infra/payments/peerpay-vendor
mkdir -p out
run=$(mktemp -d out/peerpay-repair.XXXXXX)
npm ci --ignore-scripts --prefix infra/payments/peerpay-notice
bash "$lane/prepare.sh" "$run/probe" "$HANDCASH"
node "$lane/run.mjs" "$STACK" "$run/probe/target/debug/peerpay-notice" "$PACK" "$run/result.json"
node --test test/payment-notice.test.mjs
```

The build extracts pinned functions into a fresh workspace. The probe supplies
replacement request and opening functions there. The original checkout remains
unchanged. The test harness makes SDK-authenticated requests to loopback and
models acknowledgement after the observed spend. No HandCash app, native
network session, mined payment or public relay participates.

A wallet integrating these changes still needs to track per-box replies and
deduplicate credits by network and outpoint across both inboxes. The primary
message remains for its own consumer. A missing proof or one over 160,000
bytes prevents a secondary post. A primary acceptance alone, a duplicate
response or an unrelated success cannot establish delivery to the recipient.
Retain the original for reconciliation until a credit is verified.
