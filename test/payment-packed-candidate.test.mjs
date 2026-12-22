// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { artifact, expected, verify } from '../infra/payments/packed-candidate/verify.mjs';
import { digest, hashJson } from '../src/json.mjs';

function sample() {
  const data = expected('pinned');
  const artifacts = {
    stock: { sha256: data.notices.probeSha256 }, repair: { sha256: data.rust.probeSha256 },
    toolbox: data.selection.client, message: data.notices.client, sdk: { version: '4.4.0' }
  };
  const locks = { storage: data.selection.lockSha256, notice: data.notices.driver['package-lock.json'] };
  return { data, artifacts, locks };
}

test('the packed replay requires correct independently supplied artifact digests', () => {
  const bytes = Buffer.from('fixture');
  assert.deepEqual(artifact('pack', bytes, digest(bytes)), { name: 'pack', sha256: digest(bytes) });
  assert.throws(() => artifact('pack', bytes, ''));
  assert.throws(() => artifact('pack', bytes, digest('different')));
});

test('published failures, stock Rust gaps and repair results stay separate', () => {
  const { data, artifacts, locks } = sample();
  const baseline = verify('published', expected('published'), artifacts, locks);
  const pinned = verify('pinned', data, artifacts, locks);
  assert.deepEqual(baseline.notices.counts, { PASS: 20, FAIL: 18, BLOCKED: 8 });
  assert.deepEqual(pinned.notices.counts, { PASS: 42, FAIL: 4, BLOCKED: 0 });
  assert.equal(pinned.rust.counts.PASS, 4);
  assert.throws(() => verify('combined', data, artifacts, locks), 'Cannot relabel pinned SDK evidence');
  data.rust.originalAttemptsSha256 = baseline.notices.reportSha256;
  assert.throws(() => verify('pinned', data, artifacts, locks));
});

test('fresh TS outpoints retain their output index and the raw evidence remains distinct', () => {
  const { data, artifacts, locks } = sample();
  const original = verify('pinned', data, artifacts, locks);
  const row = data.rust.attempts.find(r => r.direction === 'ts-rust');
  row.output = '11'.repeat(32) + ':0';
  assert.throws(() => verify('pinned', data, artifacts, locks));
  data.rust.attemptsSha256 = hashJson(data.rust.attempts);
  const repeated = verify('pinned', data, artifacts, locks);
  assert.notEqual(original.rust.reportSha256, repeated.rust.reportSha256);
  assert.equal(original.rust.semanticSha256, repeated.rust.semanticSha256);
  row.output = row.output.slice(0, -1) + '1';
  data.rust.attemptsSha256 = hashJson(data.rust.attempts);
  assert.throws(() => verify('pinned', data, artifacts, locks));
});

test('a rehashed change to a receipt, repair, route, credit or failure requires review', () => {
  for (const [suite, change] of [
    ['notices', rows => { rows.find(row => row.outcome === 'FAIL').outcome = 'PASS'; }],
    ['anointment', rows => { rows[0].repeatFundingRequests++; }],
    ['fallback', rows => { rows[0].posts++; }],
    ['rust', rows => { rows.find(row => row.direction === 'rust-ts').output = '99'.repeat(32) + ':1'; }],
    ['selection', rows => { rows[0].reopened.authorization = false; }],
    ['funded', rows => { rows[1].validatedChildren++; }]
  ]) {
    const { data, artifacts, locks } = sample();
    change(data[suite].attempts);
    data[suite].attemptsSha256 = hashJson(data[suite].attempts);
    data.rust.originalAttemptsSha256 = data.notices.attemptsSha256;
    assert.throws(() => verify('pinned', data, artifacts, locks));
  }
});
