// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cases, record, verify } from '../infra/payments/onecolor-wallet/verify.mjs';
import { hashJson } from '../src/json.mjs';

function sample() {
  const payment = { delivered: 2, distinct: 1, deposits: 1, signCalls: 0, attempts: 1,
    credit: 29, review: false, stage: 'credited' };
  return [
    { issued: 100, recipient: 29, change: 71, credited: 29, signed: 1, fixtureCredits: 1 },
    { issued: 12, recipient: 5, change: 7, credited: 5, signed: 1, fixtureCredits: 1 },
    { signed: 1, recipientCredit: 0, handoffRecovered: false },
    payment,
    { ...payment, credit: 0, review: true, stage: 'authorized' }
  ].map((evidence, index) => ({ id: cases[index], evidence }));
}

test('wallet recovery has its own verdict even when redelivery and duplicate prevention pass', () => {
  const receipt = record({ control: sample(), upgrade: sample() });
  for (const attempt of verify(receipt)) {
    assert.deepEqual(Object.values(attempt.results), ['PASS', 'PASS', 'FAIL', 'PASS', 'FAIL']);
  }
  const bad = sample();
  bad[3].evidence.credit = 58;
  assert.equal(verify(record({ control: sample(), upgrade: bad }))[1].results[cases[3]], 'FAIL');
});

test('recomputes verdicts and rejects relabeling, missing cases, changed pins and extra fields', () => {
  for (const alter of [
    r => { r.claim = 'certified'; },
    r => { r.attempts[0].cases[2].verdict = 'PASS'; },
    r => { r.attempts[1].cases.pop(); },
    r => { r.attempts[1].cases[0].evidence.extra = 'unreviewed'; },
    r => { r.pins.right.revision = 'other'; },
    r => { r.attempts.reverse(); }
  ]) {
    const r = structuredClone(record({ control: sample(), upgrade: sample() }));
    alter(r);
    delete r.sha256;
    r.sha256 = hashJson(r);
    assert.throws(() => verify(r));
  }
});

test('wallet storage evidence retains both directions and requires the return balance', async () => {
  const { combinedReceipt } = await import('../infra/payments/onecolor-wallet/verify.mjs');
  const pairs = [['left', 'right'], ['right', 'left']];
  const before = pairs.map(([issuer, recipient]) => ({ issuer, recipient, supply: 100, change: 71, accepted: 29 }));
  const report = combinedReceipt(
    { commit: 'a'.repeat(40), sourceHash: 'b'.repeat(64) },
    { mode: 'archive', name: '@bsv/wallet-toolbox-client', version: '3.0.1', sha256: 'c'.repeat(64) },
    {
      published: before.map(row => ({ ...row, reason: 'RECEIVED_LOCKING_SCRIPT_MISSING' })),
      candidate: before.map(row => ({ ...row, inventory: 29, available: 29, afterReturn: [80, 20] }))
    }
  );
  assert.deepEqual(verify(report).candidate.map(row => row.verdict), ['PASS', 'PASS']);
  assert.deepEqual(verify(report).published.map(row => row.verdict), ['FAIL', 'FAIL']);
  report.layers.candidate[0].afterReturn = [71, 29];
  delete report.sha256;
  report.sha256 = hashJson(report);
  assert.throws(() => verify(report));
});

test('a verified pre-credit interruption requires a fresh attempt but only one effective credit', () => {
  const recovered = sample();
  recovered[2].evidence = { signed: 1, recipientCredit: 29, handoffRecovered: true };
  recovered[4].evidence = { ...recovered[3].evidence, attempts: 2 };
  const reports = verify(record({ control: sample(), upgrade: recovered }));
  assert.deepEqual(Object.values(reports[1].results), Array(5).fill('PASS'));
  for (const change of [{ attempts: 1 }, { credit: 58 }, { signCalls: 1 }, { deposits: 2 }]) {
    const altered = structuredClone(recovered);
    Object.assign(altered[4].evidence, change);
    assert.equal(verify(record({ control: sample(), upgrade: altered }))[1].results[cases[4]], 'FAIL');
  }
});

test('upgrade pins match the registry lock and reject mixed-generation receipts', async () => {
  const { readFileSync } = await import('node:fs');
  const { upgraded } = await import('../infra/payments/onecolor-wallet/source.mjs');
  const read = path => JSON.parse(readFileSync(new URL('../infra/payments/onecolor-wallet/' + path, import.meta.url)));
  const lock = read('package-lock.json').packages;
  const deps = read('package.json').dependencies;
  assert.deepEqual(upgraded, {
    sdk: '4.4.0', color: '0.4.1', epic: '0.1.2', templates: '2.5.0', toolbox: '3.1.0'
  });
  for (const [key, value] of Object.entries(upgraded)) {
    const name = '@bsv/' + ({ color: 'color-permission-module', toolbox: 'wallet-toolbox-client' }[key] ?? key);
    const pkg = lock['node_modules/' + name];
    assert.equal(deps[name], value);
    assert.equal(pkg.version, value);
    assert.equal(new URL(pkg.resolved).origin, 'https://registry.npmjs.org');
    assert.match(pkg.integrity, /^sha512-/);
  }
  const old = structuredClone(record({ control: sample(), upgrade: sample() }));
  Object.assign(old.upgraded, { color: '0.3.1', epic: '0.1.1', toolbox: '3.0.1' });
  Object.assign(old.drivers, {
    'transfer.mjs': '8f815a4695a7372c55b3d329295dde56428b4f5e21e92cf4551c5db23ad5509b',
    'source.mjs': 'e3ed9cb6cbf730e7a4118364718a5653da679ff3f8eafc6ef33077749522b97d',
    'package-lock.json': '8837e509f8be9c88d5bc84d5ee606782ccde1206b99d0af42d7cd76793b82107',
    'verify.mjs': '48408ea29d555c199cba9c506bebc82f756551e7024db121edb5c0257bdf921e'
  });
  delete old.sha256;
  old.sha256 = hashJson(old);
  assert.equal(verify(old)[1].results[cases[2]], 'FAIL');
  old.upgraded.toolbox = upgraded.toolbox;
  delete old.sha256;
  old.sha256 = hashJson(old);
  assert.throws(() => verify(old));
});

test('replays complete prior inventory drivers without accepting a mixed driver set', () => {
  const prior = record({ control: sample(), upgrade: sample() });
  Object.assign(prior.upgraded, { color: '0.4.0', toolbox: '3.0.2' });
  Object.assign(prior.drivers, {
    'source.mjs': '0a9c67e20dc0af42c845ba06a11027e04c2207af630787fd0f20ef6d2026c327',
    'package-lock.json': '3112cafeba302b7ac0fef5f0f1d8f470b1db052a585733ec833c8dd70efe4c85',
    'verify.mjs': 'fd1884f1fd144f39e73bd4c2ff376661ee85d9aca595664bfe748e958e2925af'
  });
  delete prior.sha256;
  prior.sha256 = hashJson(prior);
  assert.equal(verify(prior)[0].results[cases[2]], 'FAIL');
  const actual = prior.drivers['transfer.mjs'];
  prior.drivers['transfer.mjs'] = '8f815a4695a7372c55b3d329295dde56428b4f5e21e92cf4551c5db23ad5509b';
  prior.drivers['verify.mjs'] = 'ccfd2eb506074a3e37feb9703876bccde2afc272c04c51f31d2fb3edefa41a5e';
  delete prior.sha256;
  prior.sha256 = hashJson(prior);
  assert.equal(verify(prior)[0].results[cases[2]], 'FAIL');
  prior.drivers['transfer.mjs'] = actual;
  delete prior.sha256;
  prior.sha256 = hashJson(prior);
  assert.throws(() => verify(prior));
});

test('a duplicate reply must identify the exact original and avoid a second import', async () => {
  const { checkDuplicate } = await import('../infra/payments/onecolor-wallet/transfer.mjs');
  const original = { txid: 'a'.repeat(64), id: 'b'.repeat(64) + '_0', units: 5n };
  const existing = { ...original, state: 'existing' };
  checkDuplicate(original, existing, 1);
  for (const changed of [{ state: 'added' }, { state: undefined }, { txid: 'c'.repeat(64) },
    { id: 'other' }, { units: 6n }]) {
    assert.throws(() => checkDuplicate(original, { ...existing, ...changed }, 1));
  }
  assert.throws(() => checkDuplicate(original, existing, 2));
});
