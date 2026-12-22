// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { hashJson } from '../../../src/json.mjs';

export const originalPack = '36d4cc04745604733a40fdfe070c404101d1971e8b116a04dc2f5af0281a8d78';
export const cases = ['same-primary', 'clock-ahead', 'accepted-without-writing',
  'changed-before-switch', 'changed-before-noop', 'changed-during-copy',
  'source-drops-selection', 'source-changed-during-copy'];

// Each row describes the two persisted choices and write authorization
// immediately and after reopening. Freeze observed failures too.
const local = ['local', 'local', true, true];
const backup = ['backup', 'backup', true, true];
const published = [
  local,
  ['backup', 'local', true, false],
  ['backup', 'local', true, false],
  ['backup', 'external', true, false],
  ['local', 'external', true, false],
  ['backup', 'external', true, false],
  local,
  ['external', 'local', true, false]
];
const candidate = [
  local,
  backup,
  ['backup', 'local', false, false],
  ['local', 'external', false, false],
  ['local', 'external', false, false],
  ['backup', 'external', false, false],
  local,
  ['external', 'local', false, false]
];
const first = [...candidate.slice(0, 6),
  ['local', 'backup', false, false],
  ['external', 'backup', false, false]
];

export function verify(report) {
  const { profile, summary, attempts, client } = report;
  assert.equal(report.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(report.schema, 'tpnil-primary-selection@1');
  assert.equal(report.externalRequests, 0);
  assert.equal(hashJson(attempts), report.attemptsSha256);
  assert.equal(client.name, '@bsv/wallet-toolbox-client');
  assert.ok(['candidate', 'published', 'first'].includes(profile));
  if (profile === 'published') assert.equal(client.version, '2.18.2');
  else assert.match(client.sha256, /^[a-f0-9]{64}$/);
  assert.equal(profile === 'first', client.sha256 === originalPack);
  const expected = { published, first, candidate }[profile];
  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  assert.equal(attempts.length, cases.length * 2);
  for (const repetition of [1, 2]) {
    const rows = attempts.filter(row => row.repetition === repetition);
    assert.deepEqual(rows.map(row => row.variant), cases);
    for (const [index, row] of rows.entries()) {
      const { variant, immediate, reopened } = row;
      const [source, target, now, later] = expected[index];
      const same = variant === 'same-primary';
      const skew = variant === 'clock-ahead';
      const fail = profile === 'published' ? !same : profile === 'first' && variant.startsWith('source-');
      assert.equal(row.outcome, fail ? 'FAIL' : 'PASS');
      if (fail) assert.ok(row.reason);
      counts[row.outcome]++;
      if (variant.endsWith('during-copy')) assert.equal(row.injected, true);
      assert.equal(row.decision, profile === 'published' || same || skew ? 'acknowledged' : 'refused');
      for (const snapshot of [immediate, reopened]) {
        assert.equal(snapshot.recordsIntact, true);
        assert.deepEqual(snapshot.stores, [source, target]);
      }
      assert.equal(immediate.authorization, now);
      assert.equal(reopened.authorization, later);
      if (same || variant === 'changed-before-noop') assert.deepEqual(row.calls, []);
      if (profile === 'candidate' && variant.startsWith('source-')) assert.deepEqual(row.calls, ['local']);
      if (profile === 'candidate' && [cases[1], cases[2], cases[6]].includes(variant)) {
        assert.equal(row.reconciled.authorization, true);
        assert.deepEqual(row.reconciled.stores, ['backup', 'backup']);
        assert.equal(row.returned.authorization, true);
        assert.deepEqual(row.returned.stores, ['local', 'local']);
      }
    }
  }
  assert.deepEqual(counts, summary);
}
