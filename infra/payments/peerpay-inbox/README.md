# PeerPay inbox recovery across deliveries and restarts

**LAB_SELF_TEST_ONLY.** A first sender pays a recipient with PeerPay closed,
open, or receiving an older response from its inbox. The recipient must be
able to credit every intended output once, distinguish an outage from an
empty inbox, and reopen without a second actionable copy. A payment
substituted after review must never reach wallet acceptance.

## What ran

Each profile used 19 cases twice. The [runner](run.mjs) sends synthetic
payments with the locked Message Box 2.9.0 sender. The [application adapter](ui.mjs)
loads the specified frontend's React components, inbox logic, compatibility
helpers, SDK and receiver client. The [loopback relay](relay.mjs) uses the same
authenticated identity for HTTP and WebSocket, with the
[pinned ID check](../peerpay-notice/README.md#reproduce). A separate
[wallet fixture](../peerpay-notice/fixture.mjs) validates the incoming
transaction and a recipient-signed child of the selected output. Synthetic
parents have no inputs and cannot fund live payments.

| Receiver | SDK | Message Box | PASS | FAIL |
| --- | --- | --- | ---: | ---: |
| [Baseline](observations/2026-12-28/baseline.json) at [fb3857e](https://github.com/p2ppsr/peerpay/commit/fb3857eeb709e01439c5230894090fed8cdcac83) | 2.6.0 | 2.4.1 | 10 | 28 |
| [Retry UI](observations/2026-12-28/retry.json) at [e1530d4](https://github.com/p2ppsr/peerpay/commit/e1530d460e798b7ddeb0de5e52ac3593d2c76b2b) | 2.6.0 | 2.4.1 | 14 | 24 |
| [Same retry UI with provisional packages](observations/2026-12-28/packages.json) | 4.4.0 | 2.10.0 | 12 | 26 |
| [Revised frontend with the same provisional packages](observations/2026-12-28/candidate.json) | 4.4.0 | 2.10.0 | 38 | 0 |

The last row is a local source snapshot. Each report binds the loaded source
files by SHA-256, dependency versions and lockfile integrity. The two
provisional rows share the same package inputs. Replacing only the packages
left the delivery races and introduced a failure accepting legacy BEEF. The
revised application also preserves the client's source-bound payment object
during review and normalizes the older wire format at its input boundary.

| Customer outcome | Cases |
| --- | --- |
| Receive once and reopen | Ordinary receipt, legacy BEEF, repeated live notice, missing acknowledgment after credit, later original using a previously acknowledged ID |
| Keep the reviewed payment intact | A replacement behind an unchanged ID produces no credit or acknowledgment. A second live delivery after an initially empty list produces one row |
| Recover missed updates | Return to the foreground, rejoin after a disconnect with a queued payment, recover from initial listener refusal |
| Preserve arrivals during the initial list | Delayed empty, same or distinct rows, and a stale response after acceptance |
| Recover after a failed read | Retry with an arriving payment, the same row, another sender, an already accepted row or a second failure |

The distinct-sender cases use bulk acceptance and compare both credited
outpoints to the originals. Interrupted acknowledgment leaves one retained
notice at the relay. Reopening tests a new client and a remounted application
with browser storage preserved. This is a same-browser recovery observation.

JSDOM provides the DOM without layout or browser rendering. The adapter
substitutes identity display, outgoing form, sounds, toast recording and
telemetry. Socket timing and list snapshots are controlled. The UI uses a
fixture wallet instead of native application startup, storage or discovery.
The result is limited to application behavior with these packages. It
does not establish native wallet behavior, public routing, mining, browser
layout or upgrade safety across every wallet.

## Replay

Use trusted sources only. The runner executes TypeScript from the provided
checkout. Use the lab Node version and set `STACK` to a local TS Stack
checkout containing the pinned message ID check. Set `FRONTEND` to the
`frontend` directory of an isolated PeerPay checkout at the intended
revision. Start with its lockfile. For a provisional comparison, install
the exact client and SDK tarballs in that disposable checkout, retaining
the updated lockfile. The [packed profile](../packed-candidate/README.md)
describes the corresponding package inputs.

```sh
mkdir -p out
run=$(mktemp -d out/inbox-replay.XXXXXX)
lane=infra/payments/peerpay-inbox
npm ci --ignore-scripts --prefix infra/payments/peerpay-notice
npm ci --ignore-scripts --prefix "$lane"
npm ci --ignore-scripts --legacy-peer-deps --prefix "$FRONTEND"
node "$lane/run.mjs" "$STACK" "$FRONTEND" "$run/result.json"
node --input-type=module - "$run/result.json" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hashJson } from './src/json.mjs';
const report = JSON.parse(readFileSync(process.argv[2]));
const rows = report.attempts;
assert.equal(report.attemptsSha256, hashJson(rows));
assert.equal(rows.length, 38);
assert.equal(new Set(rows.map(r => [r.name, r.repetition].join('/'))).size, 38);
for (const row of rows) assert.equal(row.outcome, 'PASS', row.name);
JS
```

The runner preserves observed failures in its JSON. The final check requires
all outcomes to pass and is expected to fail on the three historical profiles.
Compare the recorded original and credit outpoints, subscription counts,
acknowledgments, retained notices and request order when diagnosing differences.
