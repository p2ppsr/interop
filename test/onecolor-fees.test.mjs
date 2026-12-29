// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verify } from '../infra/payments/onecolor/fees/verify.mjs';
import { hashJson, parseJson } from '../src/json.mjs';

const read = () => parseJson(readFileSync(new URL('../infra/payments/onecolor/fees/observation.json', import.meta.url)));
function reject(change) {
  const sample = read();
  change(sample.payload, ...sample.payload.trials[0]);
  sample.sha256 = hashJson(sample.payload);
  assert.throws(() => verify(sample));
}

test('the released packages exclude a funded retry with and without another pending spend', () => {
  assert.deepEqual(verify(read()), { PASS: 4, FAIL: 4 });
});

test('a reported success requires the same input, returned units, signature and provider spend', () => {
  reject((_, trial) => { trial.retry = 'ab'.repeat(32); });
  reject((_, trial) => { trial.issuer = 100; });
  reject((_, trial) => { trial.observed[2].provider = 0; });
  reject((_, trial) => { trial.observed[3].wallet = []; });
  reject((_, trial) => { trial.calls[0].result = 'unobserved'; });
  reject((_, trial, parallel) => { parallel.calls[1].input = parallel.other.input; });
  reject((_, trial, parallel) => { parallel.children[1] = 'ca'.repeat(32); });
  reject((_, trial, parallel) => { parallel.signatures.push(parallel.signatures[0]); });
});

test('a lost response never authorizes reselection, an additional signature or a new spend', () => {
  reject((_, a, b, before) => { before.calls.push(before.calls[0]); });
  reject((_, a, b, before, after) => { after.observed = before.observed; });
  reject((_, a, b, before, after) => { after.signatures.push('fe'.repeat(32)); });
  reject((_, a, b, before, after) => { after.transactions++; });
});

test('the fee replay requires fresh transactions, exact archive hashes and no external requests', () => {
  reject(p => { p.trials[1] = p.trials[0]; });
  reject(p => { p.pins[0].sha256 = '00'.repeat(32); });
  reject(p => { p.pins[1].version = '0.3.1'; });
  reject(p => { p.externalRequests = 1; });
  reject((_, trial) => { trial.posts.push('ac'.repeat(32)); });
});
