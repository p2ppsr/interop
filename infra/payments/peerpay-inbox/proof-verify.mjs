// SPDX-License-Identifier: Apache-2.0
// Replay the acceptance decision without importing either application or driver dependencies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digest, equal, hashJson, parseJson } from '../../../src/json.mjs';

export const cases = ['identical', 'parent-proof', 'subject-proof', 'reused-id', 'plain-beef'];
const files = ['proof-run.mjs', 'proof-verify.mjs', 'ui.mjs', 'relay.mjs', 'package-lock.json',
  '../peerpay-notice/fixture.mjs', '../peerpay-notice/relay.mjs', '../peerpay-notice/package-lock.json'];
const hex = /^[a-f0-9]{64}$/;

export function seal({ stack, sources, versions, trials }) {
  const driver = hashJson(files.map(file => [file, digest(readFileSync(new URL(file, import.meta.url)))]));
  const payload = { claim: 'LAB_SELF_TEST_ONLY', schema: 'tpnil-peerpay-proof@1', driver, stack, sources, versions, trials };
  return { payload, sha256: hashJson(payload) };
}

export function verify(report, pin) {
  const { stack, sources, versions, trials } = report.payload;
  if (pin) assert.equal(hashJson({ sources, versions }), pin, 'Unexpected frontend');
  assert.ok(equal(report, seal(report.payload)), 'Unexpected receipt or driver');
  assert.equal(stack, '7adb874651059388195df550611fa05f13d1a674');
  assert.match(sources.lock, hex);
  assert.match(sources['utils/useInbox.ts'], hex);
  assert.equal(trials.length, 2 * cases.length);
  const seen = new Set();
  const counts = { PASS: 0, FAIL: 0 };
  for (const [i, trial] of trials.entries()) {
    const { name, deliveries } = trial;
    assert.equal(name, cases[i % cases.length]);
    assert.equal(trial.repetition, 1 + Math.floor(i / cases.length));
    assert.equal(deliveries.length, 2);
    const [first, next] = deliveries;
    const distinct = name === 'reused-id';
    for (const item of deliveries) {
      assert.match(item.envelope, hex);
      assert.match(item.notice, hex);
      assert.match(item.outpoint, /^[a-f0-9]{64}:0$/);
    }
    assert.equal(first.outpoint !== next.outpoint, distinct);
    assert.equal(first.envelope !== next.envelope, name !== 'identical');
    assert.equal(first.notice === next.notice, distinct || name === 'identical');
    assert.equal(first.format, name === 'plain-beef' ? 'plain' : 'atomic');
    assert.equal(next.format, 'atomic');
    assert.equal(first.proof, 'none');
    assert.equal(next.proof, name.endsWith('-proof') ? name.split('-')[0] : 'none');
    const originals = distinct ? deliveries : [first];
    for (const { outpoint } of originals) {
      assert.ok(!seen.has(outpoint), 'Original repeated across cases');
      seen.add(outpoint);
    }
    const expected = {
      name, repetition: trial.repetition, deliveries,
      reopened: { actionable: Number(distinct), result: distinct ? 'accepted' : 'none' },
      attempts: originals.length, credits: originals.map(row => row.outpoint),
      created: originals.length, signed: originals.length,
      acks: originals.map(row => row.notice), retained: Number(!distinct)
    };
    counts[equal(trial, expected) ? 'PASS' : 'FAIL']++;
  }
  return counts;
}

if (import.meta.main) console.log(verify(parseJson(readFileSync(process.argv[2])), process.argv[3]));
