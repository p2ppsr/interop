// SPDX-License-Identifier: Apache-2.0
// Independently verify the frozen V010 supplement without loading a package.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { digest, equal, hashJson, parseJson } from '../../../../src/json.mjs';
import { harness } from '../verify.mjs';
import { pins as current } from '../release-pins.mjs';

const read = file => readFileSync(new URL(file, import.meta.url));
export const pins = parseJson(read('../observations/release-profiles.json')).payload.pins;
const files = ['run.mjs', 'exercise.mjs', 'verify.mjs', '../archives.mjs', '../observations/release-profiles.json', '../release-pins.mjs'];
const fingerprint = () => hashJson({ component: harness(), files: files.map(f => [f, digest(read(f))]) });
const faults = ['missingParent', 'lostReply'];
const hex = /^[a-f0-9]{64}$/;

export function seal(trials, externalRequests, packages = pins) {
  const payload = { scope: 'LAB_SELF_TEST_ONLY', program: 'ISI-8/0.1.0', vector: 'V010',
    harness: fingerprint(), pins: packages, trials, externalRequests };
  return { payload, sha256: hashJson(payload) };
}

export function verify(receipt) {
  const { trials } = receipt.payload;
  assert.ok(Array.isArray(trials));
  const prior = equal(receipt.payload.pins, pins);
  const expected = seal(trials, 0, prior ? pins : current);
  // A receipt from ae18a32 can only describe the original dependency pair.
  if (prior && receipt.payload.harness === '9c2950f057a2e45404504a5b12d7b1a04b7828185224027a7103868d2f675833') {
    expected.payload.harness = receipt.payload.harness;
    expected.sha256 = hashJson(expected.payload);
  }
  assert.ok(equal(receipt, expected), 'Unexpected harness, receipt, packages or network traffic');
  assert.equal(trials.length, 2);
  const seen = new Set();
  for (const cases of trials) {
    assert.ok(Array.isArray(cases));
    assert.deepEqual(cases.map(c => c.fault), faults);
    for (const trial of cases) {
      const { fault, attempts: [{ id, parent, beef }] } = trial;
      assert.match(parent, /^[a-f0-9]{64}\.0$/);
      for (const value of [id, parent.slice(0, 64), beef]) {
        assert.match(value, hex);
        assert.ok(!seen.has(value), 'Reused transaction, source or proof');
        seen.add(value);
      }
      const missing = fault === 'missingParent';
      const attempts = (missing ? [false, false, true] : [true])
        .map(accepted => ({ id, parent, beef, accepted }));
      const pending = posts => ({ pending: [id], held: [], units: 0, persisted: Number(!missing), posts, credits: 0 });
      const done = { pending: [], held: [id + '.0'], units: 100, persisted: 1, posts: attempts.length, credits: 1 };
      const admissions = [pending(1), pending(1), ...(missing ? [pending(2)] : []), done, done];
      assert.ok(equal(trial, { fault, attempts, admissions, credits: [id], creates: 1, approvals: 1, broadcast: [] }), fault);
    }
  }
  return { PASS: trials.length * faults.length, FAIL: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(verify(parseJson(readFileSync(process.argv[2]))));
}
