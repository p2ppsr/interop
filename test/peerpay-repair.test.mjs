// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hashJson, parseJson } from '../src/json.mjs';
import { verify } from '../infra/payments/peerpay-current/repair/verify.mjs';

const raw = readFileSync(new URL('../infra/payments/peerpay-current/repair/observation.json', import.meta.url));

test('PeerPay notice IDs retain two stock Rust failures and both directions of the repair', () => {
  const report = parseJson(raw);
  assert.deepEqual(verify(report), { PASS: 10, FAIL: 2 });
  const failures = report.payload.rows.filter(row => row.outcome === 'FAIL');
  assert.ok(failures.every(row => row.profile === 'baseline' && row.direction === 'rust-ts'));
});

test('Rehashing cannot erase the broken baseline or substitute a different run', () => {
  for (const change of [
    data => { data.rows[1].outcome = 'PASS'; },
    data => { data.rows.pop(); },
    data => { data.rows[7] = data.rows[10]; },
    data => { data.pins.repair.commit = data.pins.baseline.commit; },
    data => { data.probes.repair = data.probes.baseline; },
    data => { data.artifacts['@bsv/sdk'].version = '4.0.0'; },
    data => { data.driver = '0'.repeat(64); }
  ]) {
    const report = parseJson(raw);
    change(report.payload);
    report.sha256 = hashJson(report.payload);
    assert.throws(() => verify(report), assert.AssertionError);
  }
});

test('Both repaired repetitions require the observed outpoint, spend, interruption, retries and single ACK', () => {
  for (const fields of [
    { original: '0'.repeat(64) + ':1' }, { verifiedSpend: false }, { credits: 2 },
    { primary: 400 }, { slimRetry: 200 }, { lostReply: 200 }, { payment: 200 },
    { acknowledgements: 0 }, { acknowledgements: 2 }, { retained: [] }
  ]) {
    for (const repetition of [1, 2]) {
      const report = parseJson(raw);
      const row = report.payload.rows.find(r =>
        r.profile === 'repair' && r.direction === 'rust-ts' && r.repetition === repetition);
      Object.assign(row, fields);
      report.sha256 = hashJson(report.payload);
      assert.throws(() => verify(report), assert.AssertionError);
    }
  }
});
