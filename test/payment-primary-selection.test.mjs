// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { verify } from '../infra/payments/primary-selection/verify.mjs';
import { hashJson } from '../src/json.mjs';

const dir = new URL('../infra/payments/primary-selection/observations/2026-12-22/', import.meta.url);
const load = profile => JSON.parse(readFileSync(new URL(profile + '.json', dir)));

test('legacy storage evidence retains published and provisional results on one matrix', () => {
  const baseline = load('published');
  const first = load('first');
  const final = load('candidate');
  for (const report of [baseline, first, final]) {
    verify(report);
    for (const field of ['driverSha256', 'verifierSha256', 'lockSha256', 'node', 'platform']) {
      assert.equal(report[field], baseline[field]);
    }
  }
  assert.equal(final.client.sha256, 'bad0492f29ed99a689fad5885dae3507af09733a5e1e4924c754cd0604650ab5');
  assert.deepEqual([baseline, first, final].map(r => [r.summary.PASS, r.summary.FAIL]), [[2, 14], [12, 4], [16, 0]]);
});

test('a rehashed result cannot hide a lost selection or an unexpected write', () => {
  for (const change of [
    attempt => { attempt.reopened.stores[1] = 'backup'; },
    attempt => { attempt.reopened.authorization = true; },
    attempt => { attempt.immediate.recordsIntact = false; },
    attempt => { attempt.calls.push('backup'); }
  ]) {
    const result = load('candidate');
    const row = result.attempts.find(r => r.variant === 'source-changed-during-copy');
    // One store has an independent selection. It must remain untouched.
    change(row);
    result.attemptsSha256 = hashJson(result.attempts);
    assert.throws(() => verify(result));
  }
});

test('the pack that funds known transactions preserves every storage switch result', () => {
  const paired = load('known-transaction');
  const revised = load('candidate');
  verify(paired);
  assert.deepEqual(paired.client, load('funded-candidate').client);
  for (const field of ['driverSha256', 'verifierSha256', 'lockSha256', 'attemptsSha256']) {
    assert.equal(paired[field], revised[field]);
  }
});

test('conditional primary writes reach both lost-write probes before reopen', async () => {
  const { digest } = await import('../src/json.mjs');
  const result = load('../2026-12-28/combined');
  verify(result);
  assert.equal(result.driverSha256, digest(readFileSync(new URL('../../run.mjs', dir))));
  assert.equal(result.client.sha256, '137f6e72c199a286200d9c9e31bc8dedf6fedb85489c2b03c3e3aeb5d32adb91');
  assert.deepEqual(result.summary, { PASS: 16, FAIL: 0, BLOCKED: 0 });
  for (const row of result.attempts) {
    if (row.variant === 'accepted-without-writing') assert.deepEqual(row.calls, ['local', 'backup']);
    if (row.variant === 'source-drops-selection') assert.deepEqual(row.calls, ['local']);
  }
});
