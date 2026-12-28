// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verify } from '../infra/payments/peerpay-inbox/verify.mjs';
import { hashJson } from '../src/json.mjs';

const dir = new URL('../infra/payments/', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, dir)));
const load = name => read('peerpay-inbox/observations/2026-12-28/' + name + '.json');

test('the same inbox workload retains all three failing profiles', () => {
  const candidate = load('candidate');
  verify(candidate);
  for (const [name, passed] of Object.entries({ baseline: 10, retry: 14, packages: 12 })) {
    const report = load(name);
    assert.equal(report.attemptsSha256, hashJson(report.attempts));
    assert.deepEqual(report.drivers, candidate.drivers);
    const cases = r => r.attempts.map(a => [a.name, a.repetition]);
    assert.deepEqual(cases(report), cases(candidate));
    assert.equal(report.attempts.filter(a => a.outcome === 'PASS').length, passed);
    assert.throws(() => verify(report));
  }
});

test('a passing label cannot hide a missing case, a second credit, or the wrong receipt', () => {
  for (const change of [
    rows => rows.pop(),
    rows => { rows[1] = rows[0]; },
    rows => { rows[0].observed.credits[0] = rows[1].original; },
    rows => { rows.find(a => a.name === 'late-other').observed.credits.fill(rows[0].original); },
    rows => { rows.find(a => a.name === 'interrupted-ack').observed.retained = 0; },
    rows => { rows.find(a => a.name === 'changed-after-review').observed.attempts++; }
  ]) {
    const report = load('candidate');
    change(report.attempts);
    report.attemptsSha256 = hashJson(report.attempts);
    assert.throws(() => verify(report));
  }
});

test('the Rust sender failure stays separate from the ID-only control', () => {
  const report = read('peerpay-current/observation.json');
  assert.equal(report.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(report.attemptsSha256, hashJson(report.attempts));
  assert.equal(report.attempts.length, 6);
  for (const repetition of [1, 2]) {
    const result = direction => report.attempts.find(a => a.repetition === repetition && a.direction === direction);
    const failed = result('rust-ts');
    const control = result('rust-ts-id-control');
    assert.deepEqual([failed.outcome, failed.http, failed.code], ['FAIL', 400, 'ERR_MESSAGEID_REQUIRED']);
    assert.equal(control.original, failed.original);
    for (const row of [result('ts-rust'), control]) {
      assert.equal(row.outcome, 'PASS');
      assert.equal(row.verifiedSpend, true);
    }
  }
});
