# Authenticated PeerPay notice replay

**LAB_SELF_TEST_ONLY.** Can a recipient derive a spendable output from a payment
notice, and can either party recover after losing a reply? This lane runs two
fresh repetitions of 23 checks alongside the [routing rehearsal](../../../docs/payment-journeys.md).
It uses synthetic identities and no-input funding parents. No real funds,
public relay, customer data or vendor account participates.

The [interrupted advertisement replay](publication/README.md) covers a separate
failure mode when the wallet already holds the advertisement and the overlay
returns an empty result after a lost reply.

## Observed on 2026-12-22

| Client | PASS | FAIL | BLOCKED |
| --- | ---: | ---: | ---: |
| [Published 2.9.0](observations/2026-12-22/published.json) | 20 | 18 | 8 |
| [First provisional TS Stack #1978](observations/2026-12-22/candidate.json) | 42 | 4 | 0 |
| [Revised provisional pack](observations/2026-12-22/revised.json) | 42 | 4 | 0 |
| [Route check](observations/2026-12-22/route-check.json) | 42 | 4 | 0 |
| [Single HTTP fallback](observations/2026-12-22/single-attempt.json) | 42 | 4 | 0 |

[TS Stack d372e0d](https://github.com/bsv-blockchain/ts-stack/commit/d372e0dac7c3aee5841974e343f9938cfa20a3d9)
repeats the same failures. A [separate repair control](../peerpay-vendor/README.md)
keeps that exact TS package and changes the two Rust transport paths. Each
direction then passes twice.

The first provisional pack came from [0510c0e](https://github.com/bsv-blockchain/ts-stack/commit/0510c0ece16bae4ffbb2945465a48515f345f510).
The package still declares 2.9.0. Its SHA-256 is
`e01c0f05d6f46e916b315753ed9c38f674ceff96f54ba3538bbd9cb37656a44f`.
The [revised pack](https://github.com/bsv-blockchain/ts-stack/commit/baaa86c9dced7b0cbeb491d419d527d885c519eb)
has SHA-256 `63b5c6e7ddc96bd8cece849fc0e024c2ba40e0addd29aa7a84c9e17f2ba0390b`.
Each result binds its package, driver, Rust binary, SDK, server ID check,
attempts and observer counts. TS fixture counts describe calls to create,
sign and credit. The Rust recipient's separate proof is `rustChildVerified`.

| Observation | Result in each repetition |
| --- | --- |
| TS to Rust with a BRC-2 recipient adapter | The provisional body passes the unmodified inner parser after either SDK or Rust decryption. The recipient signs a child spending output 0. The published body fails. |
| Rust to TS with an ID, with and without BRC-2 | The provisional client credits output 1 once and acknowledges it. The published client lists neither notice. The clear body isolates the field format only. |
| Conflicting or incomplete derivation fields and a changed original under the same ID | Published credits each. Provisional refuses each before internalization. |
| Original relay binding | Provisional accepts a copied listing on its original relay without querying the default host. Published fails. |
| Missing and conflicting routes, unequal quotes, fee change after signing | Published lacks the preflight method. Provisional declines ambiguous and paid routes before funding, stops a newly priced delivery and retries the original when free. |
| Recovery and negative controls | Both versions retain one signature after refusal or lost reply. Duplicate delivery never proves credit. After an interrupted acknowledgement a fresh client verifies the existing credit and retries acknowledgement. Wrong output, value, sender, key, recipient and damaged ciphertext cannot earn a credit. |

### Two unchanged paths still fail twice

1. **TS to Rust.** The [original Rust opener](https://github.com/HandCash/HANDCASH-DESKTOP/blob/673c531717245c6e1b78a3f1bfcd883ca11c9f4c/native-desktop/crates/handcash-app/src/messagebox.rs#L303)
   cannot open the TS `encryptedMessage` envelope. The lab control calls
   the vendor's BRC-2 primitives with protocol `[1, "messagebox"]`, key
   `"1"` and the authenticated peer. It rejects wrong keys, corrupt bytes
   and plaintext. The original opener also runs on its own signed envelope.
2. **Rust to TS.** The [request serializer](https://github.com/HandCash/HANDCASH-DESKTOP/blob/673c531717245c6e1b78a3f1bfcd883ca11c9f4c/native-desktop/crates/handcash-app/src/messagebox.rs#L1448-L1455)
   omits `messageId`. The [TS ID check](https://github.com/bsv-blockchain/ts-stack/blob/7adb874651059388195df550611fa05f13d1a674/infra/message-box-server/src/routes/sendMessage.ts#L531-L559)
   returns HTTP 400 `ERR_MESSAGEID_REQUIRED` for both request shapes.
   The primary uses a placeholder body to isolate ID validation. The test
   also submits the secondary request independently. The [application](https://github.com/HandCash/HANDCASH-DESKTOP/blob/673c531717245c6e1b78a3f1bfcd883ca11c9f4c/native-desktop/crates/handcash-app/src/messagebox.rs#L2725-L2739)
   only attempts that post after primary success and ignores the result.
   Its builder includes 160,000-byte BEEF and omits 160,001-byte BEEF.

A compatible sender needs stable IDs per original and destination inbox,
encrypted delivery, explicit handling of oversized notices and a way to
retry the original until the intended receiver confirms it. The adapter
demonstrates the encrypted wire format. The two failing controls retain
the unmodified behavior.

### Loss of the fallback reply

The [additional regression](fallback.mjs) fails the socket join. The relay
stores the first HTTP notice and returns 503. In two repetitions the
[published client](observations/2026-12-22/fallback-base.json) submits a second
POST and receives a duplicate rejection. The [revised client](observations/2026-12-22/fallback-review.json)
from [2d5846c](https://github.com/bsv-blockchain/ts-stack/commit/2d5846ceea58f3accb8a2498010602e0ad0d8b0f)
returns the original 503 and sends once. Each run observes one signature,
one recoverable output, one credit and one acknowledgement. These separate
checks track duplicate delivery attempts and leave the original matrix intact.

## Reproduce

Use the repository Node version, Git, npm, Bash, shasum and a recent Rust
toolchain (tested with 1.95). Obtain public source checkouts of HandCash
Desktop and TS Stack containing the revisions above. Set `HANDCASH` and
`STACK` to their paths. From the laboratory root run

```sh
lane=infra/payments/peerpay-notice
mkdir -p out
run=$(mktemp -d out/notice.XXXXXX)
npm ci --ignore-scripts --prefix "$lane"
bash "$lane/prepare.sh" "$run/probe" "$HANDCASH"
probe="$run/probe/target/debug/peerpay-notice"
node "$lane/run.mjs" "$STACK" "$probe" "$run/published.json"
node "$lane/fallback.mjs" "$STACK" "$run/fallback-published.json"
node --test test/payment-notice.test.mjs
```

For a trusted operator-built package, set `PACK` to the local tarball from
the TS Stack message-box-client build and `SHA256` to its independently
recorded digest. Run

```sh
node "$lane/run.mjs" "$STACK" "$probe" "$run/candidate.json" "$PACK" "$SHA256"
# Additional replay for the pinned single-attempt pack only
node "$lane/fallback.mjs" "$STACK" "$run/fallback-candidate.json" "$PACK"
```

The driver executes the package locally. Use a clean build environment.
Dependencies download during preparation. During the exercise SDK fetch
is restricted to loopback and the lab supplies the advertisements and
quotes. The [workflow](../../../.github/workflows/payment-source-regressions.yml)
runs the published profile and retains its observation. [The matrix](matrix.mjs)
checks completeness and expected outcomes after writing the evidence. A
change to any frozen outcome requires review, including an improvement.

## Scope of proof

The SDK authenticates HTTP requests and responses against a loopback relay.
The server ID check, Rust serialization, envelope and payment parsing routines
come from pinned source. The ledger, fault injections, quote responses and
journal are fixtures. The Rust probe runs extracted functions with the original
Bitcoin and primitives crates. The SDK independently validates the signed
payment and child spends. The TS restart test reconstructs clients over retained
in-memory records. Full vendor HTTP sessions, disk durability, native wallet
interfaces, real discovery, SPV and broadcast remain outside this test.

## Selecting an existing inbox

[Anointment replay](anointment.mjs) captures the signed PushDrop script
from the actual host selection call. A separate sender rejects an advertisement
signed by another identity and recognizes the original. The owner reopens with
the matching spendable output on the second page. Each attempt stops at the
request to fund a new output. No advertisement is funded or broadcast.

In both repetitions the [published client](observations/2026-12-22/anointment-base.json)
requested new funding on repeated selection and again during an outage.
The [provisional client](observations/2026-12-22/anointment-review.json)
read both pages, reused the original transaction ID and declined the offline
request. Both observations use the same packages as the lost-reply test.
The lookup directory and the basket are synthetic.

Using the dependencies and empty output directory above, run

```sh
node "$lane/anointment.mjs" "$run/anointment-base.json"
node "$lane/anointment.mjs" "$run/anointment-review.json" "$PACK"
```
