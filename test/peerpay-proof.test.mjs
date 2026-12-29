// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hashJson, parseJson } from '../src/json.mjs';
import { verify as verifyInbox } from '../infra/payments/peerpay-inbox/verify.mjs';
import { verify } from '../infra/payments/peerpay-inbox/proof-verify.mjs';

const observations = new URL('../infra/payments/peerpay-inbox/observations/2026-12-29/', import.meta.url);
const load = profile => parseJson(readFileSync(new URL('proof-' + profile + '.json', observations)));
// SHA-256 of loaded files, frontend lockfile and versions at 032f0e8 and 57b4a77.
const baseline = '083a96d0c086be1fa12b317ec3b555058504c526486134e65f66b78883bc8979';
const fixed = '73f85eb6620f0660418aa609eb06f48916b8a7f6aa3d4e4b6cf14e5eba39e19f';

function changed(change) {
  const report = load('fixed');
  change(report.payload);
  report.sha256 = hashJson(report.payload);
  return verify(report, fixed);
}

test('both baseline runs offer the original again when its funding or payment proof changes', () => {
  const report = load('baseline');
  assert.deepEqual(verify(report, baseline), { PASS: 6, FAIL: 4 });
  for (const row of report.payload.trials.filter(t => t.name.endsWith('-proof'))) {
    const parent = row.name === 'parent-proof';
    assert.equal(row.reopened.actionable, 1);
    assert.equal(row.reopened.result, parent ? 'accepted' : 'failed');
    assert.equal(row.attempts, 2);
    assert.equal(row.signed, 1);
    assert.deepEqual(row.credits, Array(parent ? 2 : 1).fill(row.deliveries[0].outpoint));
    assert.equal(row.acks.length, row.credits.length);
    assert.equal(row.retained, parent ? 0 : 1);
  }
});

test('one acceptance per original across proof updates, identical notices, reused IDs and plain BEEF', () => {
  assert.deepEqual(verify(load('fixed'), fixed), { PASS: 10, FAIL: 0 });
  for (const change of [
    row => { row.reopened.actionable++; },
    row => { row.attempts++; },
    row => { row.credits.push(row.credits[0]); },
    row => { row.signed++; },
    row => { row.acks.push(row.deliveries[1].notice); },
    row => { row.retained--; }
  ]) {
    assert.deepEqual(changed(p => change(p.trials[1])), { PASS: 9, FAIL: 1 });
  }
  assert.deepEqual(changed(p => p.trials[3].credits.pop()), { PASS: 9, FAIL: 1 });
});

test('the proof replay requires pinned sources, two complete runs and distinct control payments', () => {
  for (const change of [
    p => { p.driver = 'ff'.repeat(32); },
    p => { p.sources['utils/useInbox.ts'] = 'ff'.repeat(32); },
    p => { p.trials.pop(); },
    p => { p.trials[5] = p.trials[0]; },
    p => { p.trials[1].deliveries[1].proof = 'subject'; },
    p => { p.trials[1].deliveries[1].outpoint = p.trials[0].deliveries[0].outpoint; },
    p => { p.trials[2].deliveries[1].envelope = p.trials[2].deliveries[0].envelope; },
    p => { p.trials[3].deliveries[1].notice = 'ff'.repeat(32); },
    p => { p.trials[4].deliveries[0].format = 'atomic'; }
  ]) assert.throws(() => changed(change), assert.AssertionError);
});

test('the full 38-case inbox run uses the same fixed application and published dependencies', () => {
  const report = parseJson(readFileSync(new URL('inbox-fixed.json', observations)));
  verifyInbox(report);
  const { sources, versions, stack } = load('fixed').payload;
  assert.equal(report.serverIdGate, stack);
  assert.deepEqual(report.sources, sources);
  assert.deepEqual(report.versions, versions);
  assert.equal(hashJson({ sources, versions }), fixed);
});
