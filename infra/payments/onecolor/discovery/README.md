# Withdrawing 1Color provider advertisements

**LAB_SELF_TEST_ONLY.** This [ISI-8](../../../../programs/ISI-8/0.1.0/README.md)
supplement asks when a retained client stops using a provider. It exercises
the published SHIP and SLAP discovery paths independently of the wallet
and token accounting cases.

The [recorded replay](observation.json) uses two providers advertising a
per-asset topic and lookup service. Their signed advertisements are admitted
and indexed at 1, 2 and 1,000 satoshis per output. SDK 4.4.0 routes only
the one-satoshi outputs. The other values illustrate why a directory entry
alone cannot establish reachability.

## Withdrawal

For each amount the runner signs and checks the two SHIP spends and the
two SLAP spends, applies the spent callbacks, and checks both indexes are
empty for the retired asset. A separate one-satoshi directory locator stays
available during the checks.

| One-satoshi case | Lookup | Topic submission |
| --- | --- | --- |
| Before withdrawal | Both hosts, one deduplicated result | Both hosts acknowledge |
| New client after removal | No provider | No provider |
| Retained client with routes online | Both hosts still answer | Both hosts still acknowledge |
| Retained client with routes closed | Both attempted, no answer | Both attempted, no acknowledgment |
| Original client after the five-minute cache interval | Both hosts answer during refresh, then neither on the next query | No provider |

Retiring a service requires closing the old routes and checking the directory.
When timing matters, check fresh and retained clients. A successful cold check
alone misses cached traffic. A stale result during refresh can be served after
the nominal cache interval.

## Reproduce

Use the repository Node version and a local MongoDB 8.3.16 executable.
Set `MONGOMS_SYSTEM_BINARY` to its absolute path. The runner starts a fresh
loopback-only instance and keeps the same client objects through a real
301-second wait with the default SDK cache and clock. Run from the lab root.

```sh
lane=infra/payments/onecolor/discovery
npm ci --prefix "$lane" --ignore-scripts
mkdir -p out
run=$(mktemp -d out/discovery.XXXXXX)
node "$lane/run.mjs" "$run/result.json"
node "$lane/verify.mjs" "$run/result.json"
node --test test/isi8-discovery.test.mjs
```

The verifier checks the driver and lock digest, exact route observations,
control amounts and elapsed times. The SDK creates and decodes real signed
scripts. The discovery package admits the transactions and indexes records
in MongoDB. Synthetic funding, service callbacks, endpoint availability,
the returned test output and topic acknowledgments are lab fixtures.
No public host, live funds, chain confirmation or asset transfer is involved.
