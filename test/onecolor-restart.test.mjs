// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verify } from '../infra/payments/onecolor/restart/verify.mjs';
import { hashJson, parseJson } from '../src/json.mjs';

const read = () => parseJson(readFileSync(new URL('../infra/payments/onecolor/restart/observation.json', import.meta.url)));
function reject(change) {
  const sample = read();
  change(sample.payload, ...sample.payload.trials[0]);
  sample.sha256 = hashJson(sample.payload);
  assert.throws(() => verify(sample));
}

test('V010 reopens the store, restores the original funding and reconciles a lost reply', () => {
  assert.deepEqual(verify(read()), { PASS: 4, FAIL: 0 });
});

test('rehashing cannot substitute another proof, transaction, approval or credit', () => {
  reject((_, trial) => { trial.attempts[2].beef = 'ab'.repeat(32); });
  reject((_, trial) => { trial.attempts[1].parent = 'ac'.repeat(32) + '.0'; });
  reject((_, trial) => { trial.attempts[1].id = 'ad'.repeat(32); });
  reject((_, trial) => { trial.approvals++; });
  reject((_, trial) => { trial.creates++; });
  reject((_, trial) => { trial.admissions[1].pending = []; });
  reject((_, trial) => { trial.admissions[2].units = 100; });
  reject((_, trial) => { trial.admissions.at(-1).units = 0; });
  reject((_, trial) => { trial.credits.push(trial.credits[0]); });
  reject((_, trial, lost) => { lost.attempts.push(lost.attempts[0]); });
  reject((_, trial, lost) => { lost.admissions[0].persisted = 0; });
});

test('V010 requires fresh trials, immutable packages and network isolation', () => {
  reject(p => { p.trials[1] = p.trials[0]; });
  reject(p => { p.pins[1].version = '0.3.1'; });
  reject(p => { p.pins[0].sha256 = '00'.repeat(32); });
  reject(p => { p.externalRequests = 1; });
  reject((_, trial) => { trial.broadcast.push(trial.attempts[0].id); });
});
