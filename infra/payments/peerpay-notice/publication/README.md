# Recover a receiving-service advertisement after a lost reply

**LAB_SELF_TEST_ONLY** · [Published control](control.json) · [Provisional archive](provisional.json)

When a wallet has a local advertisement but discovery has no result yet, can
the user retry without paying for another advertisement? The [earlier
case](../anointment.mjs) checked a matching advertisement and an unavailable
directory. This check covers a successful lookup that still lacks the new
advertisement after local creation.

## Results

| Client | PASS | FAIL | What happened |
| --- | ---: | ---: | --- |
| Message Box Client 2.10.0 from npm | 0 | 16 | In 12 cases the initial action, retry and reopened client each requested funding. The fixture refused the later requests. In four mixed cases, the client returned the older transaction while the original remained unresolved. |
| Provisional archive declaring 2.10.0 | 16 | 0 | One proposal. Each explicit retry used only the original bytes when a matching proof was present. The client recognized the route once the original was visible. |

The provisional archive came from [TS Stack PR #2026](https://github.com/bsv-blockchain/ts-stack/pull/2026)
at [6137940e](https://github.com/bsv-blockchain/ts-stack/commit/6137940e4440a6b736d1d5b7af2048682ef78ced).
The result applies only to the tested archive with SHA-256
`16672aeeb0dcc30d8163701927762a37c153e77b2f4f6b8a5466513126332641`.
The published control has a separate npm integrity pin. A published successor
requires a new run on the exact released bytes.

## Procedure

Use SDK 4.4.0 with a new synthetic wallet in each trial. The wallet retains a
valid signed advertisement script in a transaction with no funding inputs.
Record publication attempts in memory and disable external requests.

1. Lose either the wallet reply after output creation or the overlay response.
2. Return an empty directory or one containing an older advertisement for the
   same host. In the latter case, both advertisements are in local inventory.
   Retry with a normalized host, then reopen the client over the same wallet
   and retry again.
3. For the empty directory, supply the original transaction, omit it, or
   supply a mismatched proof when the client requests the whole transaction.
   Only the matching original may be sent to the publication fixture.
   A publication acknowledgement alone cannot make the host discoverable.
4. Retire the older listing where present. Expose the original to an
   independent reader and check the exact host, transaction and output index. The owner must now recognize that same
   advertisement without another proposal or publication.
5. Repeat both faults and all four variants with fresh identities.

These observations count requests. They do not establish real debits, public
propagation or native wallet behavior. CI repeats the installed control.
The offline tests verify both retained reports and reject changes to the
pins, observations or evidence boundaries.

## Repeat

From the root with the repository Node version, install the independent
lock and run the control. To test a trusted local package, set `PACK` to its
path and `SHA256` to the independently reviewed archive digest. The runner
executes package code. Use only a reviewed input. Check the counts printed by
the verifier. A complete observation can include failures.

```sh
lane=infra/payments/peerpay-notice/publication
node --test test/payment-publication.test.mjs
npm ci --prefix "$lane" --ignore-scripts
mkdir -p out
run=$(mktemp -d out/publication.XXXXXX)
node "$lane/run.mjs" "$run/control.json"
node "$lane/verify.mjs" "$run/control.json"
node "$lane/run.mjs" "$run/candidate.json" "$PACK" "$SHA256"
node "$lane/verify.mjs" "$run/candidate.json" "$SHA256"
```
