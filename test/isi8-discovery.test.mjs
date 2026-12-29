// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { hashJson, parseJson } from '../src/json.mjs';
import { verify } from '../infra/payments/onecolor/discovery/verify.mjs';

const raw = readFileSync(new URL('../infra/payments/onecolor/discovery/observation.json', import.meta.url));

test('ISI-8 discovery retains higher-value controls and both post-withdrawal outcomes', () => {
  const result = verify(parseJson(raw));
  assert.equal(result.amounts, 3);
  assert.ok(result.elapsedMs > 300000);
  assert.equal(result.verified, true);
});

function changed(edit) {
  const report = parseJson(raw);
  edit(report.payload, report.payload.rows[2]);
  report.sha256 = hashJson(report.payload);
  assert.throws(() => verify(report), assert.AssertionError);
}

test('Rehashing cannot replace the dependency pins or remove a signed withdrawal or control', () => {
  changed(data => { data.driver = 'f'.repeat(64); });
  changed(data => { data.dependencies['@bsv/sdk'] = '4.0.0'; });
  changed(data => { data.rows.shift(); });
  changed(data => { data.rows[0].initial = data.rows[2].initial; });
  changed((_, row) => { row.signedWithdrawals = 3; });
});

test('A short wait, a missing cache attempt or successful access to retired routes fails replay', () => {
  changed(data => { data.elapsedMs = 30000; });
  changed((_, row) => { row.afterMs = 299999; });
  changed((_, row) => { row.beforeMs = 300001; });
  changed((_, row) => { row.cold = row.warmLookup; });
  changed((_, row) => { row.warmPost = row.coldPost; });
  changed((_, row) => { row.retired = row.warmLookup; });
  changed((_, row) => { row.retiredPost = row.warmPost; });
  changed((_, row) => { row.refresh = row.next; });
  changed((_, row) => { row.afterPost = row.posted; });
  changed((_, row) => { row.next = row.refresh; });
});
