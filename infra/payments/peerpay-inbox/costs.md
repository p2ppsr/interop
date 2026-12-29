# PeerPay send and return costs

**LAB_SELF_TEST_ONLY** · [PeerPay frontend 57b4a77](https://github.com/p2ppsr/peerpay/tree/57b4a771a85fbf6f03da0dffd7920f8a45b20787/frontend) · [Current run](observations/2026-12-29/costs-proof-refresh.json)

Earlier run · [PeerPay frontend 032f0e8](https://github.com/p2ppsr/peerpay/tree/032f0e8fdce34c00d5d1b9c685b6e7416d4439e9/frontend) · [Recorded run](observations/2026-12-29/costs.json)

A sender should know the total before approval. A recipient returning a payment should know how much goes back. If the wallet response disappears, both people need a way to check the original attempt before paying again.

The [driver](costs-run.mjs) mounts the pinned React components in JSDOM and uses the frontend’s Message Box Client 2.10.0, SDK 4.4.0 and Go 0.1.20. An isolated wallet records amounts and identifies the proposed locking scripts using distinct fixture keys. It refuses every request before signing or simulates loss of the response. The relay, directory and incoming credit are fixtures. The [inbox exercise](README.md) tests actual loopback delivery separately.

| Review | Expected unsigned proposal |
| --- | --- |
| Send 5,000 sats on either hosted origin | 5,000 to the recipient and 103,301 to the platform. The review shows 108,301 before wallet fees. |
| Send 5,000 on a lookalike domain | 5,000 to the recipient only. |
| Return a 5,000 payment on any tested origin | One credit callback followed by a single proposal of 4,000 to the original sender. The recipient keeps 1,000 before wallet fees. |
| Return below or at the minimum | At 1,999 the control stays disabled and there is no credit. At 2,000 the proposal is 1,000. |
| Lose the wallet reply during send or return | Remount the application with persistent storage after clearing tab storage. The history warning remains, the affected action is unavailable, and neither credit nor proposal repeats. |

Both revisions passed all ten cases in both repetitions. The current fixture reports a mainnet wallet without contacting a relay. This result covers unsigned requests and application state. It establishes no settlement, final wallet fee, device layout or user comprehension.

## Replay

Use the repository Node version and a clean trusted checkout of the current linked frontend. To replay the earlier run, use lab commit `acfdacf` and PeerPay `032f0e8`. Set `FRONTEND` to its absolute path. The [offline verifier](costs-verify.mjs) checks a frozen source and lockfile digest, driver identity and the expected observations. The recorded result can be verified without installing the application.

```sh
lane=infra/payments/peerpay-inbox
node "$lane/costs-verify.mjs" "$lane/observations/2026-12-29/costs.json"
node "$lane/costs-verify.mjs" "$lane/observations/2026-12-29/costs-proof-refresh.json"
node --test test/peerpay-costs.test.mjs

npm ci --prefix "$lane" --ignore-scripts
npm ci --prefix "$FRONTEND" --ignore-scripts --legacy-peer-deps
mkdir -p out
run=$(mktemp -d out/peerpay-costs.XXXXXX)
LANG=en_US.UTF-8 node "$lane/costs-run.mjs" "$FRONTEND" "$run/result.json"
node "$lane/costs-verify.mjs" "$run/result.json"
```
