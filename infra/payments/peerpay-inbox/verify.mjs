// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { digest, hashJson } from '../../../src/json.mjs';

const scenarios = [
  'receive', 'retry-arrival', 'repeated-notice', 'interrupted-ack', 'changed-after-review',
  'foreground', 'rejoin', 'listener-refused', 'late-empty', 'late-same', 'late-other',
  'late-accepted', 'retry-same', 'retry-other', 'retry-accepted', 'retry-fail',
  'after-ready', 'reused-id', 'legacy-beef'
];

export function verify(report) {
  assert.equal(report.schema, 'tpnil-peerpay-inbox@1');
  assert.equal(report.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(report.attemptsSha256, hashJson(report.attempts));
  for (const path of ['run.mjs', 'relay.mjs', 'ui.mjs', 'package-lock.json',
    '../peerpay-notice/fixture.mjs', '../peerpay-notice/relay.mjs', '../peerpay-notice/package-lock.json']) {
    assert.equal(report.drivers[path], digest(readFileSync(new URL(path, import.meta.url))), path);
  }
  const remaining = new Set(scenarios.flatMap(name => [name + '/1', name + '/2']));
  for (const { name, repetition, original, observed, outcome } of report.attempts) {
    assert(remaining.delete(name + '/' + repetition), 'Unexpected or repeated case ' + name);
    assert.equal(outcome, 'PASS', name);
    const replaced = name === 'changed-after-review';
    const lostAck = name === 'interrupted-ack';
    const count = replaced ? 0 : ['late-other', 'retry-other', 'reused-id'].includes(name) ? 2 : 1;
    assert.match(original, /^[0-9a-f]{64}:\d+$/);
    assert.equal(observed.attempts, count, name);
    assert.equal(observed.credits.length, count, name);
    assert.equal(new Set(observed.credits).size, count, name);
    if (count) assert(observed.credits.includes(original), name);
    assert.equal(observed.signatures, Math.max(1, count), name);
    assert.deepEqual(observed.acks, Array(count).fill(!lostAck), name);
    assert.equal(observed.retained, replaced || lostAck ? 1 : 0, name);
    assert.equal(observed.rows, replaced ? 1 : 0, name);
  }
  assert.equal(remaining.size, 0, 'Missing ' + [...remaining].join(', '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verify(JSON.parse(readFileSync(process.argv[2])));
  console.log('38 PeerPay inbox cases verified');
}
