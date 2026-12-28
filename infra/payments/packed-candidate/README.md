# Comparing packed payment clients across SDK versions

**LAB_SELF_TEST_ONLY.** This optional replay isolates the effect of changing the
SDK while keeping the candidate clients and Rust probes fixed. Each profile
uses new dependency trees and runs each case twice.

| Profile | Message Box and Toolbox clients | SDK for notices and storage |
| --- | --- | --- |
| `published` | Published 2.9.0 and 2.18.2 from the lane locks | 4.3.0 and 4.2.2 |
| `pinned` | Operator-built tarballs | 4.3.0 and 4.2.2 |
| `combined` | The same tarballs | One operator-built SDK 4.4.0 tarball |

The [notice replay](../peerpay-notice/README.md) covers authenticated
delivery, refusal and recovery. The additional checks cover signed inbox
selection and interrupted HTTP fallback. The [storage replay](../primary-selection/README.md)
checks primary selection across restart and spending a synthetic receipt.
Both candidate profiles also run the [separate Rust repair](../peerpay-vendor/README.md)
against that profile's actual notice report. The two unmodified Rust paths
still have separate failure expectations.

## Run

Use the repository Node version, npm, tar, Git, a local TS Stack checkout
containing the [pinned ID gate](../peerpay-notice/README.md#reproduce) and
the two distinct Rust binaries from those driver instructions. Use only
trusted, independently built packages and probes. The runner executes local
code. A matching SHA-256 identifies bytes and conveys no trust in their origin.

The replay installs dependencies offline with scripts disabled. To fill an
empty npm cache, prepare both locks in a fresh directory before the run.
Only this optional preparation and building the prerequisites may need
network access.

```sh
mkdir -p out
base=$(mktemp -d out/payment-replay.XXXXXX)
for lane in peerpay-notice primary-selection; do
  mkdir "$base/$lane"
  cp infra/payments/"$lane"/package*.json "$base/$lane/"
  npm ci --prefix "$base/$lane" --ignore-scripts --no-audit --no-fund
done
```

From the laboratory root, set each path and its independently recorded
lowercase SHA-256. Supply the client edition of Wallet Toolbox. Select a new
output path whose parent exists.

```sh
node infra/payments/packed-candidate/run.mjs "$STACK" "$base/results" \
  "$SDK" "$SDK_SHA" "$TOOLBOX_CLIENT" "$TOOLBOX_SHA" \
  "$MESSAGE_CLIENT" "$MESSAGE_SHA" "$STOCK_PROBE" "$STOCK_SHA" \
  "$REPAIRED_PROBE" "$REPAIRED_SHA"
node --test test/payment-packed-candidate.test.mjs
```

The runner verifies and snapshots all five inputs. The combined profile pins
the local SDK and its SHA-512 integrity in disposable manifests and locks. It
changes only the expected SDK version in the disposable funded verifier, then
checks the installed version. No source lane or previous observation changes.

## Read the evidence

Each profile retains the original reports and raw outpoints. The
`comparison.json` record identifies the artifacts, locks, report digests,
outcomes and semantic digests. A completed replay matches the frozen
observations, including FAIL and BLOCKED rows. A missing `completed` time
indicates an incomplete comparison. Inspect the retained reports before
running again in a new directory.

The comparison ignores only the varying transaction IDs on five named TS
sender cases after checking their format and output index. The drivers
verify the original transaction within each attempt. The comparison retains
deterministic Rust outpoints, counts, request sequences and decisions. Each
candidate profile must independently match the same expected attempts.

The lab uses synthetic identities, no-input funding parents, local IndexedDB
fixtures and loopback HTTP. These checks grant no release or conformance
credit. They cover neither live payments nor deployed vendor clients.
