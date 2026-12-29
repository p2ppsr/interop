// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonical, digest, hashJson, parseJson } from '../../../src/json.mjs';
import { pins, upgraded, requirePair } from './source.mjs';

const drivers = ['package-lock.json', 'source.mjs', 'transfer.mjs', 'invoice.mjs', 'run.mjs', 'verify.mjs'];
export const freeze = () => ({
  schema: 'tpnil-isi8-wallet@1', claim: 'LAB_SELF_TEST_ONLY',
  scope: 'desktop-source-synthetic-funding-and-storage',
  pins, upgraded, drivers: Object.fromEntries(drivers.map(name =>
    [name, digest(readFileSync(new URL(name, import.meta.url)))]))
});

const invoice = {
  delivered: 2, distinct: 1, deposits: 1, signCalls: 0, attempts: 1,
  credit: 29, review: false, stage: 'credited'
};
const targets = {
  'ISI8-WALLET-01': { issued: 100, recipient: 29, change: 71, credited: 29, signed: 1, fixtureCredits: 1 },
  'ISI8-WALLET-02': { issued: 12, recipient: 5, change: 7, credited: 5, signed: 1, fixtureCredits: 1 },
  'ISI8-WALLET-03': { signed: 1, recipientCredit: 29, handoffRecovered: true },
  'ISI8-WALLET-04': invoice,
  'ISI8-WALLET-05': { ...invoice, attempts: 2 }
};
export const cases = Object.keys(targets);

function evaluate(rows) {
  assert.equal(rows.length, cases.length);
  return rows.map(({ id, evidence }, index) => {
    assert.equal(id, cases[index]);
    const target = targets[id];
    assert.deepEqual(Object.keys(evidence).sort(), Object.keys(target).sort());
    for (const [name, field] of Object.entries(evidence)) {
      assert.equal(typeof field, typeof target[name]);
      if (typeof field === 'number') assert(Number.isSafeInteger(field) && field >= 0);
      if (name === 'stage') assert(['authorized', 'credited'].includes(field));
    }
    return { id, verdict: canonical(target) === canonical(evidence) ? 'PASS' : 'FAIL', evidence };
  });
}

export function record(observations) {
  const layers = ['control', 'upgrade'];
  const attempts = layers.map(layer => ({ layer, cases: evaluate(observations[layer]) }));
  const result = { ...freeze(), attempts };
  return { ...result, sha256: hashJson(result) };
}

export function combinedReceipt(overlay, candidate, layers) {
  const drivers = ['combined.mjs', 'bindings.mjs', '../onecolor/package-lock.json', '../onecolor/wallet.mjs',
    '../onecolor/packages.mjs', '../onecolor/provider.mjs'];
  const combinedDrivers = Object.fromEntries(drivers.map(name =>
    [name, digest(readFileSync(new URL(name, import.meta.url)))]));
  assert.match(overlay.commit, /^[a-f0-9]{40}$/);
  assert.match(overlay.sourceHash, /^[a-f0-9]{64}$/);
  assert.equal(candidate.name, '@bsv/wallet-toolbox-client');
  assert.equal(candidate.mode, 'archive');
  assert.match(candidate.sha256, /^[a-f0-9]{64}$/);
  assert.match(candidate.version, /^[0-9]+\.[0-9]+\.[0-9]+$/);
  const rows = {};
  for (const label of ['published', 'candidate']) {
    assert.equal(layers[label].length, 2);
    rows[label] = layers[label].map((row, index) => {
      const { verdict, ...sample } = row;
      const pair = index === 0 ? ['left', 'right'] : ['right', 'left'];
      assert.deepEqual([sample.issuer, sample.recipient], pair);
      const start = { issuer: pair[0], recipient: pair[1], supply: 100, change: 71, accepted: 29 };
      const good = { ...start, available: 29, inventory: 29, afterReturn: [80, 20] };
      if (sample.reason) {
        assert.equal(canonical(sample), canonical({ ...start, reason: 'RECEIVED_LOCKING_SCRIPT_MISSING' }));
      } else {
        assert.deepEqual(Object.keys(sample).sort(), Object.keys(good).sort());
        assert(Array.isArray(sample.afterReturn) && sample.afterReturn.length === 2);
        for (const n of [sample.supply, sample.change, sample.accepted, sample.available, sample.inventory, ...sample.afterReturn]) {
          assert(Number.isSafeInteger(n) && n >= 0);
        }
      }
      return { ...sample, verdict: canonical(sample) === canonical(good) ? 'PASS' : 'FAIL' };
    });
  }
  const result = {
    ...freeze(), schema: 'tpnil-isi8-wallet-storage@1', id: 'ISI8-WALLET-06',
    scope: 'desktop-source-recording-provider-local-idb', overlay, candidate, combinedDrivers, layers: rows
  };
  return { ...result, sha256: hashJson(result) };
}

// Historical receipts keep their engine, lock and driver identities. Match
// each entire prior bundle at 7d6c773, d54e3f7 or ae18a32 and still derive every verdict and pin.
function compare(receipt, expected) {
  const { drivers, upgraded, combinedDrivers } = receipt;
  const previous = combinedDrivers
    ? 'dc41b611fcd436e368fa558ce0fe384da9066ec47c5f587d2d6ed50a833fdd0d'
    : 'e44cdb3f69f6562f7422899bc946a6d02615d786746e63e288fbe1804f106da1';
  const beforeInventory = combinedDrivers
    ? '450e7f37bb7529dfd0bef451d4e7726c1734dba7c214206944318052e8054d33'
    : '49c82a8d351416a19bcdb05c96e84342ca798c69946883fe7351734602864eb3';
  const beforeFeeRetry = combinedDrivers
    ? 'e8b36bdcbbed4f4feab105cdf7caee9871acd2345df763bd9084f036a420e210'
    : 'ab9762a04c8a4935a64d2b9da1760acf7885b82197ad75e047e702f8151fe91b';
  const bundle = { drivers, upgraded };
  if (expected.combinedDrivers) bundle.combinedDrivers = combinedDrivers;
  if ([previous, beforeInventory, beforeFeeRetry].includes(hashJson(bundle))) {
    const { sha256, ...body } = { ...expected, ...bundle };
    expected = { ...body, sha256: hashJson(body) };
  }
  assert.equal(canonical(receipt), canonical(expected), 'Invalid receipt or different source, order or verdict');
}

export function verify(receipt) {
  if (receipt.schema === 'tpnil-isi8-wallet-storage@1') {
    const result = combinedReceipt(receipt.overlay, receipt.candidate, receipt.layers);
    compare(receipt, result);
    return result.layers;
  }
  const recomputed = record(Object.fromEntries(receipt.attempts.map(a => [a.layer, a.cases])));
  compare(receipt, recomputed);
  return recomputed.attempts.map(a => ({
    layer: a.layer, results: Object.fromEntries(a.cases.map(row => [row.id, row.verdict]))
  }));
}

if (import.meta.main) {
  requirePair();
  const receipt = parseJson(readFileSync(process.argv[2]));
  console.log(JSON.stringify({ claim: receipt.claim, attempts: verify(receipt) }));
}
