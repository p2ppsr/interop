// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verify } from '../infra/payments/onecolor/verify.mjs';
import { hashJson, parseJson } from '../src/json.mjs';
import { checkCatalog, checkSchema } from '../src/core.mjs';

const read = name => parseJson(readFileSync(new URL('../' + name, import.meta.url)));
const observation = name => read('infra/payments/onecolor/observations/' + name + '.json');
const catalog = read('programs/ISI-8/0.1.0/catalog.json');

test('ISI-8 is draft-only and every numbered appendix example has one coverage owner', () => {
  checkCatalog(catalog);
  assert.equal(catalog.vectors.length, 22);
  assert.ok(catalog.vectors.every(v => !v.executable));
  assert.throws(() => checkSchema('catalog-v2', { ...catalog, schemaVersion: '0.2.0' }));
  const matrix = read('programs/ISI-8/0.1.0/coverage.json');
  assert.equal(matrix.scope, 'LAB_SELF_TEST_ONLY');
  for (const [appendix, count] of Object.entries({ A: 159, B: 45, C: 56 })) {
    let number = 1;
    for (const group of matrix.groups.filter(g => g.appendix === appendix)) {
      assert.equal(group.first, number);
      assert.ok(group.last >= group.first);
      assert.ok(catalog.vectors.some(v => v.id === group.vector && v.reference.includes('/' + matrix.revision + '/')));
      assert.ok(['partial', 'unsupported', 'blocked'].includes(group.coverage));
      assert.ok(group.note.length > 20);
      number = group.last + 1;
    }
    assert.equal(number, count + 1);
  }
});

test('preserves submission, lookup, inline script and bootstrap regressions in separate layers', () => {
  const names = ['prior', 'current', 'provisional', 'prior-cpm', 'prior-retry', 'deployment-only', 'proven-only', 'combined'];
  const results = names.map(name => {
    const receipt = observation(name);
    const totals = verify(receipt);
    for (const run of receipt.payload.runs) {
      assert.equal(run.rows.length, 14);
      assert.ok(run.rows.every(r => catalog.vectors.some(v => v.id === r.vector)));
    }
    return [totals.PASS, totals.FAIL, totals.BLOCKED];
  });
  assert.deepEqual(results, [
    [10, 14, 4], [16, 8, 4], [22, 4, 2], [22, 4, 2],
    [24, 4, 0], [26, 2, 0], [24, 2, 2], [28, 0, 0]
  ]);
  assert.equal(observation('prior').payload.pins[0].revision, 'a9ac003451f4f93423169924029b98247e2edf48');
  assert.equal(observation('current').payload.pins[0].revision, 'dccee0c7120e72ceb172d6f2c6d0e6fe20ebfd88');
  const lost = name => observation(name).payload.runs.map(r =>
    r.facts.unavailable.faults.find(f => f.fault === 'lost'));
  assert.deepEqual(lost('prior-retry').map(row => row.before), [3, 3]);
  for (const row of lost('combined')) {
    assert.deepEqual([row.before, row.resubmits, row.original, row.recovered], [1, 0, 0, 100]);
  }
  assert.deepEqual(observation('combined').payload.pins.slice(0, 3).map(p => p.sha256), [
    'd155fac54c3dbaba29e703d02baca916bb4fe9c55b76311dd1562966045c1ff9',
    'abb401519346d0fed55270d4d07ba2225cbce4c6da46a1375c0be8435ed80378',
    '8a9f993cd889d36f35883b6879b6c75f90d102f4f11041fbd2a2f25ed353a64c'
  ]);
});

test('rehashed receipts cannot omit a repetition, invent a credit or present a stale result as current', () => {
  for (const change of [
    p => p.runs.pop(),
    p => { p.runs[1].facts = p.runs[0].facts; },
    p => { p.runs[0].facts.return.final = [80, 29]; },
    p => { p.runs[0].facts.credit.replay = 58; },
    p => { p.runs[0].facts.proven.refused.pop(); },
    p => { p.runs[0].facts.spentCredit.credits = 2; },
    p => { p.runs[0].facts.authority.afterBurn = [12, 1]; },
    p => { p.runs[0].facts.unavailable.signed = 2; },
    p => { p.runs[0].facts.unavailable.faults[1].original = 100; },
    p => { p.runs[0].facts.lifecycle.competingSpendsRefused = 0; },
    p => { p.runs[0].facts.query.current[1] = 1; },
    p => { p.runs[0].facts.split.packets.pop(); },
    p => { p.runs[0].facts.receiptChecks.credited = 29; },
    p => { p.runs[0].rows.reverse(); },
    p => { p.pins[3].version = '0.0.0'; },
    p => { p.scope = 'CERTIFIED'; },
    p => { p.externalRequests = 1; }
  ]) {
    const receipt = observation('combined');
    change(receipt.payload);
    receipt.sha256 = hashJson(receipt.payload);
    assert.throws(() => verify(receipt));
  }
});
