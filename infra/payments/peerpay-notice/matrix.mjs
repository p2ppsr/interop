// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { hashJson } from '../../../src/json.mjs';

// Freeze the scope independently of the collector. Untouched Rust paths
// remain separate from controls using the provisional adapter.
export const unchanged = ['ts-rust-original', 'rust-ts-original-request'];
const exposed = ['ts-rust-brc2-control', 'rust-ts-id-control', 'rust-ts-brc2-control',
  'conflicting-instructions', 'partial-instructions', 'changed-after-list', 'bind-origin'];
const preflight = ['no-route', 'conflicting-routes', 'unequal-fees', 'fee-change-after-preflight'];
export const cases = [
  'ts-local-control', 'rust-local-control', 'ts-legacy-nested-control',
  'wrong-output', 'wrong-amount', 'wrong-sender', 'wrong-key',
  'wrong-recipient-and-corrupt-envelope', 'interrupted-ack-and-restart', 'delivery-refused',
  ...unchanged, ...exposed, ...preflight
];

export function summarize(attempts) {
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  for (const repetition of [1, 2]) {
    const rows = attempts.filter(row => row.repetition === repetition);
    assert.deepEqual(rows.map(r => r.name).sort(), [...cases].sort(), 'Incomplete or duplicate attempt');
  }
  assert.equal(attempts.length, cases.length * 2);
  for (const row of attempts) {
    assert.ok(Object.hasOwn(summary, row.outcome));
    if (row.outcome !== 'PASS') assert.ok(row.reason);
    summary[row.outcome]++;
  }
  return { summary, attemptsSha256: hashJson(attempts), attempts };
}

// A change to a frozen result (including an unexpected improvement) requires
// review. The original recorded FAIL or BLOCKED always remains visible.
export function verifyObservation({ profile, attempts, attemptsSha256, summary }) {
  assert.ok(['published', 'candidate'].includes(profile));
  const actual = summarize(attempts);
  assert.equal(attemptsSha256, actual.attemptsSha256);
  assert.deepEqual(summary, actual.summary);
  for (const row of attempts) {
    const baseline = profile === 'published';
    const expected = unchanged.includes(row.name) || (baseline && exposed.includes(row.name)) ? 'FAIL'
      : baseline && preflight.includes(row.name) ? 'BLOCKED' : 'PASS';
    assert.equal(row.outcome, expected, row.name + ' changed, review the retained observation');
    if (expected === 'BLOCKED') assert.equal(row.reason, 'No preflight method');
    if (expected === 'FAIL' && exposed.includes(row.name)) {
      const failure = {
        'ts-rust-brc2-control': ['Rust did not recover a usable payment', 0],
        'rust-ts-id-control': ['TS did not list the Rust payment', 0],
        'rust-ts-brc2-control': ['TS did not list the Rust payment', 0],
        'conflicting-instructions': ['Missing expected rejection: Recipient accepted conflicting metadata', 1],
        'partial-instructions': ['Missing expected rejection: Recipient accepted conflicting metadata', 1],
        'changed-after-list': ['Missing expected rejection: Accepted a different original after review', 1],
        'bind-origin': ['Got unwanted rejection: Could not accept on the original relay', 0]
      };
      assert.deepEqual([row.reason, row.observed.credits], failure[row.name]);
    }
    if (row.name === 'rust-ts-original-request') {
      assert.deepEqual(row.primary, { status: 400, code: 'ERR_MESSAGEID_REQUIRED' });
      assert.equal(row.reason, 'Relay rejected the unmodified Rust request');
      assert.equal(row.http, 400);
      assert.equal(row.code, 'ERR_MESSAGEID_REQUIRED');
    }
    if (row.name === 'ts-rust-original') assert.equal(row.reason, 'Rust did not recover a usable payment');
  }
}
