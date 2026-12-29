# PeerPay with the December 28 Rust peer

**LAB_SELF_TEST_ONLY.** The [retained replay](observation.json) uses the
[December 28 source](https://github.com/HandCash/HANDCASH-DESKTOP/commit/b3198c062b52daa92e96bfe62f04acf3bc650004)
for payment serialization, envelope processing and output recovery. The
[older baseline](../peerpay-notice/README.md) and
[separate repair](../peerpay-vendor/README.md) keep their own results.

| Direction | Independent observation | Results |
| --- | --- | --- |
| TS to Rust | The issuer posts an encrypted payment. The Rust recipient opens it and signs a child of output 0. The TS verifier validates that spend. | 2 PASS |
| Rust to TS | The serializer sends an encrypted body without a message ID. The pinned TS message ID check returns HTTP 400 with `ERR_MESSAGEID_REQUIRED`. | 2 FAIL |
| Rust to TS with ID supplied by the lab | A separate run for the same synthetic outpoint adds the ID. The TS recipient credits output 1 once, demonstrates a spend and acknowledges it. | 2 PASS |

The control isolates the missing field using the same source functions and
synthetic payment. Encryption is fresh on each run. The control leaves the
unmodified failures visible. No GUI, live relay, mined payment or third-party
service ran. The Rust probe calls extracted functions in a temporary Cargo
workspace. The TS driver supplies authenticated HTTP to a loopback relay.

The [HandCash #83 comparison](repair/README.md) replays both directions on the
newer Rust source with and without the proposed ID fix.

## Replay

Use the lab Node version, Rust, Python 3, Git and trusted local sources.
Set `STACK` to a checkout containing the [pinned message ID check](../peerpay-notice/README.md#reproduce)
and `HANDCASH` to a checkout containing the cited revision. Set `FRONTEND`
to the installed [PeerPay package profile](../peerpay-inbox/README.md#replay)
with Message Box client 2.10.0 and SDK 4.4.0. The evidence records package
integrity and hashes for the driver, lockfile and compiled probe. Run from
the repository root.

```sh
mkdir -p out
run=$(mktemp -d out/current-peer.XXXXXX)
lane=infra/payments/peerpay-current
npm ci --ignore-scripts --prefix infra/payments/peerpay-notice
bash "$lane/prepare.sh" "$run/probe" "$HANDCASH"
node "$lane/run.mjs" "$STACK" "$FRONTEND" "$run/probe/target/debug/peerpay-notice" "$run/result.json"
```

The runner expects the recorded missing-ID failures. Review any change
to that expectation against the observed route and spend before updating it.
