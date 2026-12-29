// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hashJson, parseJson } from '../src/json.mjs';
import { verify } from '../infra/payments/peerpay-inbox/costs-verify.mjs';

const dir = new URL('../infra/payments/peerpay-inbox/observations/2026-12-29/', import.meta.url);
const raw = readFileSync(new URL('costs-proof-refresh.json', dir));
test('the original PeerPay price replay remains bound to its own reviewed driver', () => {
  const prior = parseJson(readFileSync(new URL('costs.json', dir)));
  assert.deepEqual(verify(prior), { PASS: 20, FAIL: 0 });
  prior.payload.driver = parseJson(raw).payload.driver;
  prior.sha256 = hashJson(prior.payload);
  assert.throws(() => verify(prior), assert.AssertionError);
});

function mismatch(action, change) {
  const report = parseJson(raw);
  const row = report.payload.rows.find(item => item.action === action);
  change(row);
  report.sha256 = hashJson(report.payload);
  assert.deepEqual(verify(report), { PASS: 19, FAIL: 1 });
}

test('PeerPay displayed prices agree with unsigned outputs by origin, operation and destination', () => {
  assert.deepEqual(verify(parseJson(raw)), { PASS: 20, FAIL: 0 });
  mismatch('send', row => { row.review.recipient = null; });
  mismatch('send', row => { row.review.total = 5000; });
  mismatch('send', row => { row.proposals[0].outputs[0][0] = 'platform'; });
  mismatch('send', row => { row.proposals[0].signAndProcess = true; });
  mismatch('return', row => { row.proposals[0].outputs.push(['platform', 103301]); });
  mismatch('return', row => { row.review.kept = 0; });
});

test('an unknown send or return outcome requires review on reopen with one original proposal', () => {
  for (const name of ['lost-return', 'lost-send']) {
    mismatch(name, row => { row.reopened.warning = false; });
    mismatch(name, row => { row.reopened.disabled = false; });
    mismatch(name, row => { row.proposals.push(row.proposals[0]); });
    mismatch(name, row => { row.outcome = 'refused'; });
  }
  mismatch('lost-return', row => { row.events.push('credit'); });
  mismatch('lost-return', row => { row.events.reverse(); });
});

test('PeerPay replay requires both repetitions, pinned inputs and no transport activity', () => {
  for (const change of [
    body => { body.network = 1; },
    body => { body.source = 'ab'.repeat(32); },
    body => { body.driver = 'ab'.repeat(32); },
    body => { body.rows.pop(); },
    body => { body.rows[1] = body.rows[0]; }
  ]) {
    const report = parseJson(raw);
    change(report.payload);
    report.sha256 = hashJson(report.payload);
    assert.throws(() => verify(report), assert.AssertionError);
  }
});
