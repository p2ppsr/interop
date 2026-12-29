# PeerPay notice IDs across Rust and TypeScript

**LAB_SELF_TEST_ONLY.** An authenticated relay can reject a notice before
the recipient sees the payment. [HandCash #83](https://github.com/HandCash/HANDCASH-DESKTOP/pull/83)
adds a stable identifier to the outer request for each payment box. The
[recorded runs](observation.json) compare both [exact sources](pins.json)
with two independent synthetic outpoints per direction.

| Source | TS → Rust | Rust → TS | Separate ID control |
| --- | --- | --- | --- |
| HandCash f25275a | 2 PASS | 2 FAIL with HTTP 400 and `ERR_MESSAGEID_REQUIRED` on both boxes | Supplying only the missing ID allows one credit and ACK in both runs |
| HandCash 3382500 | 2 PASS | 2 PASS | Removing only the ID restores the HTTP 400 rejection in both runs |

The runner checks recipient signatures by spending each expected output
locally. In the repaired Rust → TS case it independently derives both IDs,
retries the smaller `inbox` notice, then loses the first `payment_inbox`
response after storage. Fresh ciphertext keeps the same ID for the same box.
Only one payment is available. Acknowledging it leaves the independent
`inbox` notice untouched.

The compiled Rust probe calls extracted payment functions and the original
Bitcoin and primitives crates. HTTP uses TS AuthFetch and a loopback relay.
The ID check comes from TS Stack at `7adb874`. Both route and field sources
must be byte-identical at `7e5491a`. The lab simulates storage, interrupted
replies and duplicate rejection. It reports `ERR_DUPLICATE_MESSAGE` with
HTTP 409 where the upstream route uses HTTP 400. A duplicate response alone
does not prove payment. The independent spend, credit and acknowledgment
checks supply that evidence here. The run excludes native app startup,
public services, mined payments and third-party certification.

## Replay

Use the [previous run's prerequisites](../README.md#replay), including
the installed PeerPay frontend with SDK 4.4.0 and Message Box client 2.10.0.
The local Git repositories must contain both TS revisions above and both
HandCash revisions in [pins.json](pins.json). The repair can be fetched
from HandCash using `refs/pull/83/head`. Run from the lab root.

```sh
mkdir -p out
run=$(mktemp -d out/peerpay-ids.XXXXXX)
lane=infra/payments/peerpay-current/repair
npm ci --ignore-scripts --prefix infra/payments/peerpay-notice
python3 "$lane/prepare.py" "$HANDCASH" "$run/probes"
node "$lane/run.mjs" "$STACK" "$FRONTEND" "$run/probes" "$run/result.json"
node "$lane/verify.mjs" "$run/result.json"
node --test test/peerpay-repair.test.mjs
```

Successful reproduction includes both baseline failures. The verifier binds
the receipt to the driver, source pins, package versions and expected
observations. Local probe hashes identify a build and can differ across
toolchains. Rebuild from the pins to independently reproduce the result.
