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

## Compare a new package set

Use [compare.mjs](compare.mjs) to compare the historical client controls with
an independently pinned SDK, Wallet Toolbox client and Message Box client.
This supplementary TypeScript check keeps the original 4.4.0 comparison and
the Rust controls separate. The checker uses the same pinned relay ID
validation and synthetic funding rules. It requires a trusted local TS
Stack checkout, cached dependencies for both lanes and the repository
Node version. Supply an exact stable version and an independent SHA-256
for each tarball. Repeat with a new output directory for each package set.

```sh
driver=infra/payments/packed-candidate/compare.mjs
node "$driver" "$STACK" "$NEW_DIR" \
  "$SDK" "$SDK_VERSION" "$SDK_SHA" \
  "$TOOLBOX_CLIENT" "$TOOLBOX_VERSION" "$TOOLBOX_SHA" \
  "$MESSAGE_CLIENT" "$MESSAGE_VERSION" "$MESSAGE_SHA"
node "$driver" --verify "$NEW_DIR" \
  "$SDK_VERSION" "$SDK_SHA" "$TOOLBOX_VERSION" "$TOOLBOX_SHA" "$MESSAGE_VERSION" "$MESSAGE_SHA"
node --test test/payment-packed-components.test.mjs
```

The control uses the original 4.3.0 and 4.2.2 SDK locks. The other lane
substitutes the three checked archives in disposable copies. A changed
dependency contract requires review. Each lane exercises primary selection
after reopening, spending an existing receipt and an interrupted delivery.
The published control retains the earlier two advertisement attempts.
The candidate uses [four independent advertisement attempts](advertisement.mjs).
An inactive entry on an earlier page permits reuse of the sole matching
advertisement. An extra spendable entry absent from discovery requires
an explicit unresolved result. Neither case permits a new funding request,
including during a lookup outage.

The control and candidate therefore have different denominators.
The control retains its expected failures. A complete comparison includes
each raw report and an independently verifiable `comparison.json` bound
to the package set and drivers. Each candidate notice report also records
its own dependency-lock SHA-256, including the SDK archive identity and
transitive dependencies. The verifier checks each report against the
projected candidate lock before accepting a comparison assembled from
separate reports. Historical controls retain their original reports.
A changed outcome stops comparison and
leaves available reports for investigation. This check runs only against
local IndexedDB and loopback fixtures. The installed wallet, Rust peer,
live discovery and relay deployments require separate evidence. See also
the [1Color wallet comparison](../onecolor-wallet/README.md#compare-the-installed-wallet-bindings-with-two-candidate-packages).
