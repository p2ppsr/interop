// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { verify } from '../infra/payments/primary-selection/verify-funded.mjs';
import { digest, hashJson } from '../src/json.mjs';

const lane = new URL('../infra/payments/primary-selection/', import.meta.url);
const read = file => readFileSync(new URL(file, lane));
const load = profile => JSON.parse(read('observations/2026-12-22/funded-' + profile + '.json'));

test('known funding output retains its inline script in direct allocation and local spending', () => {
  const published = load('published');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(published.client.integrity, lock.packages['node_modules/@bsv/wallet-toolbox-client'].integrity);
  const reports = ['published', 'prior', 'candidate'].map(profile => {
    const report = load(profile);
    verify(report);
    assert.equal(report.profile, profile);
    assert.equal(report.driverSha256, digest(read('funded-spend.mjs')));
    assert.equal(report.verifierSha256, digest(read('verify-funded.mjs')));
    assert.equal(report.lockSha256, digest(read('package-lock.json')));
    assert.equal(report.node, published.node);
    assert.equal(report.platform, published.platform);
    return report;
  });
  assert.equal(reports[2].client.sha256, '1518f66d7748cd8d7cbeb99d32e3e177028882ac5c3672348808a498cf9e36a7');
  assert.deepEqual(reports.map(r => [r.summary.PASS, r.summary.FAIL]), [[6, 4], [6, 4], [10, 0]]);
});

test('rehashed funded-spend results must preserve refusals, script bytes and one validated child per spend', () => {
  for (const [profile, change] of [
    ['prior', rows => { rows[1].source = 'spent'; }],
    ['published', rows => { delete rows[1].error; }],
    ['candidate', rows => { rows[0].returnedBytes = 0; }],
    ['candidate', rows => { rows[1].validatedChildren = 2; }],
    ['candidate', rows => rows.pop()]
  ]) {
    const result = load(profile);
    change(result.attempts);
    result.attemptsSha256 = hashJson(result.attempts);
    assert.throws(() => verify(result));
  }
});
