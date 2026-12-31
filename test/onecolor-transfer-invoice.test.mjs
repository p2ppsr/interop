// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Two synthetic wallet observations without external code.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyTransferInvoice } from '../infra/payments/onecolor-wallet/transfer-invoice.mjs';

const profile = {
  claim: 'LAB_SELF_TEST_ONLY',
  sources: { left: '1'.repeat(40), right: '2'.repeat(40), overlay: '3'.repeat(40) },
  dependencies: { sdk: '1.0.0', templates: '1.0.0', epic: '1.0.0', color: '1.0.0', toolbox: '1.0.0' },
  supply: 90, transfer: 50, payment: 20
};

function pair() {
  return ['left', 'right'].map((issuer, n) => {
    const [deploy, send, pay, marker] = [1, 2, 3, 4].map(i => String(n * 4 + i).repeat(64));
    const live = [[send + '.1', 40], [pay + '.0', 20], [pay + '.1', 30]];
    return {
      claim: profile.claim, sources: { ...profile.sources }, dependencies: { ...profile.dependencies },
      issuer, deploy, send, pay, marker,
      initial: [90, 0], split: [40, 50], final: [60, 30], reopened: [60, 30],
      transferImports: 1, spentReceipt: 'recognized', paymentPosts: 1,
      invoice: { imports: 1, settlements: 1, stage: 'credited' },
      paymentInputs: [marker + '.0', send + '.0'],
      history: [[deploy + '.0', 90], [send + '.0', 50], ...structuredClone(live)], live
    };
  });
}

test('both directions preserve one credit, one payment and the exact remaining outputs', () => {
  const rows = pair();
  rows[1].history.reverse();
  assert.deepEqual(verifyTransferInvoice(profile, rows).map(r => r.verdict), ['PASS', 'PASS']);
});

test('a recipient unable to recognize a prior credit fails independently in either direction', () => {
  for (const index of [0, 1]) {
    const rows = pair();
    rows[index].spentReceipt = 'unresolved';
    const results = verifyTransferInvoice(profile, rows);
    assert.equal(results[index].verdict, 'FAIL');
    assert.equal(results[1 - index].verdict, 'PASS');
  }
});

test('the command fails on unresolved history while preserving both verdicts', t => {
  const root = mkdtempSync(join(tmpdir(), 'paired-observations-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = fileURLToPath(new URL('../infra/payments/onecolor-wallet/transfer-invoice.mjs', import.meta.url));
  const files = ['profile', 'rows'].map(name => join(root, name + '.json'));
  const rows = pair();
  writeFileSync(files[0], JSON.stringify(profile));
  for (const broken of [false, true]) {
    if (broken) rows[1].spentReceipt = 'unresolved';
    writeFileSync(files[1], JSON.stringify(rows));
    const { status, stdout } = spawnSync(process.execPath, [run, ...files], { encoding: 'utf8' });
    assert.equal(status, broken ? 1 : 0);
    assert.deepEqual(JSON.parse(stdout).results.map(r => r.verdict), ['PASS', broken ? 'FAIL' : 'PASS']);
  }
});

test('reject a substituted pair, profile, source or dependency and unexpected fields', () => {
  const mutations = [
    r => r[0].paymentInputs.push(r[1].send + '.0'),
    r => r.forEach(row => row.paymentInputs.push('a'.repeat(64) + '.0')),
    r => r.reverse(), r => r.pop(), r => { r[1].pay = r[0].pay; },
    r => { r[0].claim = 'other'; }, r => { r[1].sources.left = '4'.repeat(40); },
    r => { r[0].dependencies.sdk = '9.9.9'; }, r => { r[0].extra = true; }
  ];
  for (const change of mutations) {
    const rows = pair();
    change(rows);
    assert.throws(() => verifyTransferInvoice(profile, rows));
  }
  assert.throws(() => verifyTransferInvoice({ ...profile, transfer: 51 }, pair()));
});

test('reject duplicate debits, missing markers, stale balances and mismatched history for either recipient', () => {
  const mutations = [
    r => r.paymentInputs.push(r.send + '.0'), r => r.paymentInputs.push(r.send + '.1'),
    r => r.paymentInputs.shift(), r => r.history.pop(), r => r.live.push(r.history[1]),
    r => { r.live[1] = r.live[2]; }, r => { r.history[0][1]--; }, r => { r.reopened[0]--; },
    r => { r.paymentPosts++; }, r => { r.invoice.imports++; }, r => { r.invoice.settlements++; },
    r => { r.transferImports++; }, r => { r.spentReceipt = 'pending'; }
  ];
  for (const index of [0, 1]) {
    for (const change of mutations) {
      const rows = pair();
      change(rows[index]);
      assert.throws(() => verifyTransferInvoice(profile, rows));
    }
  }
});
