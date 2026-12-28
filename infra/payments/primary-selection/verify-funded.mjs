// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { hashJson } from '../../../src/json.mjs';

export const priorPack = 'bad0492f29ed99a689fad5885dae3507af09733a5e1e4924c754cd0604650ab5';
export const cases = ['allocate', 'auto-known', 'auto-unknown', 'default', 'legacy-known'];

export function verify(report) {
  const { attempts, profile, client } = report;
  assert.equal(report.schema, 'tpnil-funded-spend@1');
  assert.equal(report.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(report.externalRequests, 0);
  assert.equal(report.sdk, '4.2.2');
  assert.equal(client.name, '@bsv/wallet-toolbox-client');
  assert.ok(['published', 'prior', 'candidate'].includes(profile));
  if (profile === 'published') assert.equal(client.version, '2.18.2');
  else assert.match(client.sha256, /^[a-f0-9]{64}$/);
  assert.equal(profile === 'prior', client.sha256 === priorPack);
  assert.equal(hashJson(attempts), report.attemptsSha256);
  assert.equal(attempts.length, 2 * cases.length);
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  for (const repetition of [1, 2]) {
    const rows = attempts.filter(row => row.repetition === repetition);
    assert.deepEqual(rows.map(row => row.variant), cases);
    for (const row of rows) {
      const allocating = row.variant === 'allocate';
      const refusal = row.variant === 'auto-known' && profile !== 'candidate';
      const missing = allocating && profile !== 'candidate';
      const expected = {
        variant: row.variant, repetition, inlineBytes: 25,
        outcome: refusal || missing ? 'FAIL' : 'PASS',
        source: allocating ? 'reserved' : refusal ? 'available' : 'spent',
        validatedChildren: allocating || refusal ? 0 : 1
      };
      if (allocating) expected.returnedBytes = missing ? 0 : 25;
      if (refusal) expected.error = 'WERR_INTERNAL_MISSING_FUNDING_SCRIPT';
      assert.deepEqual(row, expected);
      summary[row.outcome]++;
    }
  }
  assert.deepEqual(report.summary, summary);
}
