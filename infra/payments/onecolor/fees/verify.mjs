// SPDX-License-Identifier: Apache-2.0
// Recompute held-input and return outcomes without loading the tested packages.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { digest, equal, hashJson, parseJson } from '../../../../src/json.mjs';
import { harness } from '../verify.mjs';

const read = file => readFileSync(new URL(file, import.meta.url));
export const pins = parseJson(read('../observations/release-profiles.json')).payload.pins;
const files = ['run.mjs', 'exercise.mjs', 'verify.mjs', '../archives.mjs', '../observations/release-profiles.json'];
const fingerprint = () => hashJson({ component: harness(), files: files.map(f => [f, digest(read(f))]) });
const hex = /^[a-f0-9]{64}$/;

export function seal(trials, externalRequests, packages) {
  const payload = { scope: 'LAB_SELF_TEST_ONLY', program: 'ISI-8/0.1.0', supplement: 'fee-retry',
    harness: fingerprint(), pins: packages, trials, externalRequests };
  return { payload, sha256: hashJson(payload) };
}

export function verify(receipt, candidates = []) {
  const { trials, pins: packages } = receipt.payload;
  assert.ok([0, 2].includes(candidates.length));
  const expected = pins.map((pin, i) => {
    if (i >= candidates.length || candidates[i] === pin.sha256) return pin;
    assert.match(candidates[i], hex);
    assert.match(packages[i].version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
    return { ...pin, sha256: candidates[i], version: packages[i].version };
  });
  assert.ok(equal(receipt, seal(trials, 0, expected)), 'Unexpected driver, packages or network traffic');
  assert.ok(Array.isArray(trials) && trials.length === 2);
  const seen = new Set();
  const fresh = id => {
    assert.match(id, hex);
    assert.ok(!seen.has(id), 'Reused transaction');
    seen.add(id);
  };
  const results = { PASS: 0, FAIL: 0 };
  for (const cases of trials) {
    assert.ok(Array.isArray(cases));
    assert.deepEqual(cases.map(c => c.fault), ['fees', 'concurrent', 'ambiguous', 'lostSignable']);
    for (const trial of cases) {
      const { fault, first, other, retry, signatures } = trial;
      const concurrent = fault === 'concurrent';
      const fees = fault === 'fees' || concurrent;
      const claimed = fault === 'lostSignable';
      const recovered = fees && retry !== 'excluded';
      const items = concurrent ? [first, other] : [first];
      const posts = items.map(item => {
        const { asset, input } = item;
        assert.ok(equal(item, { asset, input }));
        assert.match(asset, /^[a-f0-9]{64}_0$/);
        assert.match(input, /^[a-f0-9]{64}\.0$/);
        fresh(asset.slice(0, 64));
        fresh(input.slice(0, 64));
        return input.slice(0, 64);
      });
      if (concurrent) fresh(signatures[0]);
      if (recovered) fresh(retry);
      const available = { available: 17, provider: 1, wallet: [first.input] };
      const reserved = { available: 0, provider: 1, wallet: [] };
      const spent = { available: 0, provider: 0, wallet: [] };
      const afterError = claimed ? reserved : available;
      const result = fees ? 'WERR_INSUFFICIENT_FUNDS' : claimed ? 'signable' : 'unobserved';
      const calls = [{ input: first.input, result }];
      if (concurrent) calls.unshift({ input: other.input, result: 'signable' });
      if (recovered) calls.push({ input: first.input, result: 'signable' });
      const transferred = recovered ? retry : null;
      assert.ok(equal(trial, {
        fault, first, ...(concurrent ? { other } : {}),
        observed: [available, afterError, ...(fees ? [available] : []), recovered ? spent : afterError],
        calls, retry: transferred ?? 'excluded',
        signatures: [...(concurrent ? [signatures[0]] : []), ...(recovered ? [retry] : [])],
        issuer: recovered ? 100 : 83, children: [transferred, ...(concurrent ? [signatures[0]] : [])],
        posts, transactions: (concurrent ? 5 : 2) + Number(recovered)
      }), fault);
      results[fees && !recovered ? 'FAIL' : 'PASS']++;
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(verify(parseJson(readFileSync(process.argv[2])), process.argv.slice(3)));
}
