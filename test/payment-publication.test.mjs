// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hashJson, parseJson } from '../src/json.mjs';
import { verify } from '../infra/payments/peerpay-notice/publication/verify.mjs';

const root = new URL('../infra/payments/peerpay-notice/publication/', import.meta.url);
const load = name => parseJson(readFileSync(new URL(name + '.json', root)));
const candidate = '16672aeeb0dcc30d8163701927762a37c153e77b2f4f6b8a5466513126332641';

test('the published control and provisional pack declare the same version but give different results', () => {
  const original = load('control'), fixed = load('provisional');
  assert.equal(original.payload.client.version, '2.10.0');
  assert.equal(fixed.payload.client.version, original.payload.client.version);
  assert.deepEqual(verify(original), { PASS: 0, FAIL: 16 });
  assert.deepEqual(verify(fixed, candidate), { PASS: 16, FAIL: 0 });
  for (const attempt of original.payload.attempts) {
    if (attempt.scenario.proof === 'mixed') {
      assert.deepEqual(attempt.proposals, [1, 1, 1, 1]);
      assert.deepEqual(attempt.outcomes, ['pending', 'different', 'different', 'original']);
    } else assert.deepEqual(attempt.proposals, [1, 2, 3, 3]);
    assert.equal(attempt.discovered, 1);
  }
  assert.throws(() => verify(original, candidate));
  assert.throws(() => verify(fixed));
  assert.throws(() => verify(fixed, 'aa'.repeat(32)));
});

function mutate(fn) {
  const record = load('provisional');
  fn(record.payload, record.payload.attempts);
  record.sha256 = hashJson(record.payload);
  return () => verify(record, candidate);
}

test('recovery cannot buy another advertisement, publish a different transaction or claim success early', () => {
  for (const change of [
    ([row]) => { row.proposals[2]++; },
    ([row]) => { row.switched++; },
    ([row]) => { row.posts[1]--; },
    ([, missing]) => { missing.posts[2]++; },
    ([, , mismatch]) => { mismatch.posts[2]++; },
    ([, , , mixed]) => { mixed.outcomes[1] = 'different'; },
    ([row]) => { row.outcomes[1] = 'original'; },
    ([row]) => { row.outcomes[3] = 'pending'; },
    ([row]) => { row.discovered = 0; }
  ]) assert.deepEqual(mutate((_, rows) => change(rows))(), { PASS: 15, FAIL: 1 });
});

test('publication checks bind both repetitions and prevent relabeling a provisional observation', () => {
  for (const change of [
    payload => { payload.source = 'published-control'; },
    payload => { payload.sdk.version = '4.3.0'; },
    payload => { payload.network = 1; },
    (_, rows) => rows.pop(),
    (_, rows) => { rows[1] = rows[0]; }
  ]) assert.throws(mutate(change));
});
