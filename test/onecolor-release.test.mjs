// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkRelease } from '../infra/payments/onecolor/release.mjs';
import { verify as restart } from '../infra/payments/onecolor/restart/verify.mjs';
import { hashJson, parseJson } from '../src/json.mjs';

const root = new URL('../infra/payments/onecolor/observations/registry-3.1.0/', import.meta.url);
const read = name => parseJson(readFileSync(new URL(name + '.json', root)));

test('the released wallet and color module pass all five repeated lanes on the same pins', () => {
  const pass = count => ({ PASS: count, FAIL: 0 });
  assert.deepEqual(checkRelease(read), {
    component: { ...pass(28), BLOCKED: 0 }, profiles: pass(4), funding: pass(4),
    restart: pass(4), fees: pass(8)
  });
});

function reject(name, mutate) {
  const record = read(name);
  mutate(record.payload, record.payload.trials?.[0]);
  record.sha256 = hashJson(record.payload);
  assert.throws(() => checkRelease(key => key === name ? record : read(key)));
}

test('a valid receipt from a different package generation cannot qualify the release', () => {
  const prior = parseJson(readFileSync(new URL('../../restart/observation.json', root)));
  assert.deepEqual(restart(prior), { PASS: 4, FAIL: 0 });
  assert.throws(() => checkRelease(name => name === 'restart' ? prior : read(name)));
  reject('restart', p => { p.harness = prior.payload.harness; });
  reject('profiles', p => { p.pins[1].version = '0.4.0'; });
  reject('funding', p => { p.pins[0].sha256 = prior.payload.pins[0].sha256; });
  reject('fees', p => { p.pins[0].version = '3.0.2'; });
  reject('component', p => { p.pins[2].sha256 = prior.payload.pins[1].sha256; });
});

test('funded recovery spends the original once and does not release a parallel reservation', () => {
  reject('fees', (_, [refused]) => { refused.calls[1].input = '00'.repeat(32) + '.0'; });
  reject('fees', (_, [refused]) => { refused.signatures.push(refused.signatures[0]); });
  reject('fees', (_, [, parallel]) => { parallel.children.reverse(); });
  reject('fees', (_, [, parallel]) => { parallel.retry = parallel.children[1]; });
  reject('fees', (_, [, , uncertain]) => { uncertain.calls.push(uncertain.calls[0]); });
  reject('fees', (_, [, , , pending]) => { pending.observed[1].available = 17; });
  reject('restart', (_, [, lost]) => { lost.credits.push(lost.credits[0]); });
});
