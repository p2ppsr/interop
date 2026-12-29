// SPDX-License-Identifier: Apache-2.0
// Offline oracle for unsigned LAB_SELF_TEST_ONLY wallet proposals.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digest, equal, hashJson, parseJson } from '../../../src/json.mjs';

export const hosted = 'https://peerpay.metanet.app';
const mirror = 'https://frontend.f1dc9a42ebab03915c809881f75d7e09.projects.babbage.systems';
const clone = hosted + '.example';
export const cases = [
  [hosted, 'send', 5000], [mirror, 'send', 5000], [clone, 'send', 5000],
  [hosted, 'return', 5000], [mirror, 'return', 5000], [clone, 'return', 5000],
  [hosted, 'return', 1999], [hosted, 'return', 2000], [hosted, 'lost-return', 5000], [hosted, 'lost-send', 5000]
];

export const source = '09bd6eb7d30538db986da0fd3115b76c59939d3799ea39ee495d0ef6a738d227';
export function seal(rows, network) {
  const files = ['costs-run.mjs', 'costs-verify.mjs', 'package-lock.json'];
  const driver = hashJson(files.map(file => [file, digest(readFileSync(new URL(file, import.meta.url)))]));
  const payload = { claim: 'LAB_SELF_TEST_ONLY', source, driver, rows, network };
  return { payload, sha256: hashJson(payload) };
}

export function verify(report) {
  const { rows } = report.payload;
  assert.ok(equal(report, seal(rows, 0)), 'Unexpected source, driver, digest or network use');
  assert.equal(rows.length, cases.length * 2);
  const results = { PASS: 0, FAIL: 0 };
  for (const [index, row] of rows.entries()) {
    const [origin, action, amount] = cases[index % cases.length];
    assert.ok(equal([row.origin, row.action, row.amount, row.repetition],
      [origin, action, amount, 1 + Math.floor(index / cases.length)]), 'Unexpected case order');
    const send = action === 'send' || action === 'lost-send';
    const blocked = !send && amount < 2000;
    const lost = action === 'lost-return' || action === 'lost-send';
    const fee = send && [hosted, mirror].includes(origin) ? 103301 : 0;
    const recipient = send ? amount : amount - 1000;
    const outputs = [['recipient', recipient], ...(fee ? [['platform', fee]] : [])];
    const review = send ? { recipient, total: amount + fee, fee }
      : { incoming: amount, returned: recipient, kept: 1000, fee: 0 };
    const expected = {
      origin, action, amount, repetition: row.repetition,
      review: blocked ? null : review,
      events: blocked ? [] : [...(send ? [] : ['credit', 'finish']), 'proposal'],
      proposals: blocked ? [] : [{ outputs, signAndProcess: false }],
      outcome: blocked ? 'disabled' : lost ? 'unconfirmed' : 'refused',
      reopened: lost ? { warning: true, disabled: true } : null
    };
    results[equal(row, expected) ? 'PASS' : 'FAIL']++;
  }
  return results;
}

if (import.meta.main) console.log(verify(parseJson(readFileSync(process.argv[2]))));
