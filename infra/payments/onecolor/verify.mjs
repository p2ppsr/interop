// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { digest, hashJson, parseJson } from '../../../src/json.mjs';

const read = path => readFileSync(new URL(path, import.meta.url));
const lock = parseJson(read('package-lock.json')).packages;
const files = ['run.mjs', 'verify.mjs', 'packages.mjs', 'provider.mjs', 'accounting.mjs',
  'lifecycle.mjs', 'settlement.mjs', 'wallet.mjs', 'package-lock.json', '../../../programs/ISI-8/0.1.0/catalog.json',
  '../../../programs/ISI-8/0.1.0/coverage.json'];
export const harness = () => hashJson(Object.fromEntries(files.map(file => [file, digest(read(file))])));
export const published = name => {
  const { version, integrity } = lock['node_modules/' + name];
  return { mode: 'registry', name, version, integrity };
};
const hex = /^[0-9a-f]{64}$/;
const prior = ['a9ac003451f4f93423169924029b98247e2edf48', 'd8ee31605558836d81434d477877e868b9dad2ed8df96f030d983db35a138799'];
const current = ['dccee0c7120e72ceb172d6f2c6d0e6fe20ebfd88', '6cc301fef7d29dc1bff5baf71d0fc809fc5efb2baa397c666d53f4a6fd55b6d6'];

function pin(value, name) {
  assert.equal(value.name, name);
  if (name === '@bsv/overlay-topics') assert.notEqual(value.mode, 'registry');
  if (['@bsv/sdk', '@bsv/templates'].includes(name)) assert.equal(value.mode, 'registry');
  if (value.mode === 'registry') {
    assert.deepEqual(value, published(name));
  } else if (value.mode === 'source') {
    assert.deepEqual(Object.keys(value).sort(), ['mode', 'name', 'revision', 'sha256']);
    assert.equal(name, '@bsv/overlay-topics');
    assert.deepEqual([value.revision, value.sha256], value.revision === prior[0] ? prior : current);
  } else {
    assert.deepEqual(Object.keys(value).sort(), ['mode', 'name', 'sha256', 'version']);
    assert.equal(value.mode, 'archive');
    assert.match(value.sha256, hex);
    assert.match(value.version, /^\d+\.\d+\.\d+$/);
  }
}

// Recompute outcomes from bounded facts. In particular, a missing credit
// blocks a return. A successful tm_color submission cannot pass V010.
export function evaluate(facts) {
  const { issuance, query, lifecycle, receiptChecks, credit, transitions, legacy,
    split, unavailable, metadata, authority, proven, spentCredit } = facts;
  assert.deepEqual(Object.keys(facts).sort(), ['authority', 'credit', 'issuance', 'legacy',
    'lifecycle', 'metadata', 'proven', 'query', 'receiptChecks', ...facts.return ? ['return'] : [],
    'spentCredit', 'split', 'transitions', 'unavailable']);
  const ids = [issuance.deploy, issuance.payment, unavailable.txid, authority.deploy, proven.txid];
  if (spentCredit.txid) ids.push(spentCredit.txid);
  if (facts.return) ids.push(facts.return.txid);
  for (const id of ids) assert.match(id, hex);
  assert.equal(new Set(ids).size, ids.length);
  assert.match(issuance.version, /^bsvwt-[0-9.]+~[a-zA-Z0-9]+$/);
  assert.deepEqual(issuance, { version: issuance.version, deploy: issuance.deploy, payment: issuance.payment,
    carrier: 7, identities: 2, issued: 100, sent: 71, declined: 1, senderPrompts: 3 });
  assert.deepEqual(query, { rejectedQuestions: 11, corruptProofRejected: true, current: query.current });
  assert.ok([[1, 0, 1, 1, 1], [1, 0, 0, 0, 0]].some(a => hashJson(a) === hashJson(query.current)));
  assert.deepEqual(lifecycle, { missingParentRejected: true, invalidSpendRejected: true, reopen: true,
    competingSpendsRefused: 1, duplicateRows: 0, history: 2, current: 1, disagreements: 2, failover: true, removal: true,
    rewind: true, restoredRows: 2 });
  assert.deepEqual(receiptChecks, { refused: 8, credited: 0, submissions: 0 });
  if (credit.error) {
    assert.deepEqual(credit, { inline: 61, listed: 0, error: 'MISSING_INLINE_SCRIPT' });
    assert.equal(facts.return, undefined);
  } else {
    assert.deepEqual(credit, { inline: 61, listed: 61, credited: 29, replay: 29, rows: 1 });
    assert.deepEqual(facts.return, { txid: facts.return.txid, final: [80, 20], txs: 3, liveOutputs: 3 });
  }
  assert.deepEqual(transitions, { admitted: 15, rejected: 5, authorities: 9, legacyBurnHistoryOnly: 5, walletOperations: 10 });
  assert.deepEqual(legacy, { legacyIndex: 1, binaryReferenceBytes: 36,
    rejected: legacy.rejected.length ? ['deploy+mint', 'transfer', 'mint'] : [] });
  assert.deepEqual(Object.keys(split).sort(), ['completed', 'packets']);
  assert.equal(typeof split.completed, 'boolean');
  const first = { count: 2, bytes: 0 }, plain = { count: 1, bytes: 0 };
  assert.deepEqual(split.packets, split.completed ? [first, plain, { count: 1, bytes: 2 }] : [first, plain, plain, plain]);
  assert.equal(unavailable.signed, 1);
  assert.ok(Number.isSafeInteger(unavailable.checks) && unavailable.checks >= 0);
  assert.equal(typeof unavailable.returned, 'boolean');
  assert.ok([0, 100].includes(unavailable.balance));
  const recoveryFields = unavailable.recovered === undefined ? {} : {
    pendingAfterRestart: 1, foreignPending: 0, uniqueBEEF: 1, attempts: unavailable.attempts, recovered: 100, faults: unavailable.faults
  };
  assert.deepEqual(unavailable, { txid: unavailable.txid, checks: unavailable.checks, signed: 1,
    returned: unavailable.returned, balance: unavailable.balance, ...recoveryFields });
  const faults = unavailable.faults ?? [];
  let faultPass = faults.length === 4;
  if (unavailable.recovered !== undefined) {
    assert.ok([1, 2].includes(unavailable.attempts));
    assert.deepEqual(faults.map(f => f.fault), ['unseeded', 'missingHistory', 'cleanup', 'lost']);
    for (const row of faults) {
      assert.deepEqual(Object.keys(row).sort(), ['before', 'fault', 'original', 'pending', 'recovered', 'resubmits']);
      assert.ok([0, 100].includes(row.original));
      assert.ok([0, 100].includes(row.recovered));
      assert.equal(typeof row.pending, 'boolean');
      assert.ok([1, 2, 3].includes(row.before));
      assert.ok([0, 1].includes(row.resubmits));
      const sameRecovery = row.recovered === 100 && row.resubmits === Number(row.fault === 'unseeded');
      const needsRetry = row.fault === 'unseeded' || row.fault === 'missingHistory';
      faultPass &&= sameRecovery && (!needsRetry || (row.pending && row.original === 0));
    }
  }
  const recovered = faultPass && unavailable.attempts === 1 && unavailable.balance === 0 && unavailable.checks > 0 && !unavailable.returned &&
    unavailable.pendingAfterRestart === 1 && unavailable.recovered === 100;
  assert.deepEqual(metadata, { reordered: true, refused: 10, canonicalIssueKey: true });
  assert.deepEqual(authority, { deploy: authority.deploy, authority: 1, value: 0, remaining: 0,
    ...authority.error ? { error: 'MISSING_INLINE_SCRIPT' } : { received: 1, receivedValue: 0, afterMint: [12, 1], afterBurn: [0, 1], afterEnd: [0, 0] } });
  const refusalSet = ['missingHeader', 'wrongRoot', 'unadmitted'];
  if (proven.error) assert.ok(['MISSING_SOURCE', 'MISSING_INLINE_SCRIPT'].includes(proven.error));
  assert.deepEqual(proven, { txid: proven.txid, refused: refusalSet,
    ...proven.error ? { error: proven.error } : { credited: 29, afterReturn: [80, 20] } });
  if (spentCredit.error === 'SPENT_CREDIT_PENDING') {
    assert.deepEqual(spentCredit, { txid: spentCredit.txid, credits: 1, error: 'SPENT_CREDIT_PENDING' });
  } else if (spentCredit.error) {
    assert.ok(['NO_DEPLOYMENT_RETRY', 'NO_COMPLETION_WRITE'].includes(spentCredit.error));
    assert.deepEqual(spentCredit, { error: spentCredit.error });
  } else {
    assert.match(spentCredit.txid, hex);
    assert.deepEqual(spentCredit, { txid: spentCredit.txid, credits: 1, available: 71, txs: 2 });
  }
  const verdicts = [true, query.current.slice(2).every(n => n === 0), true, true, !credit.error,
    facts.return ? true : null, true, legacy.rejected.length === 3, split.completed, recovered];
  const rows = [...verdicts.entries()].map(([index, value]) => [index + 1, value]);
  rows.push([17, true], [18, !authority.error], [21, !proven.error],
    [22, spentCredit.error?.startsWith('NO_') ? null : !spentCredit.error]);
  return rows.map(([index, result]) => ({
    vector: 'ISI-8-V' + String(index).padStart(3, '0'),
    outcome: result === null ? 'BLOCKED' : result ? 'PASS' : 'FAIL'
  }));
}

export function verify(receipt) {
  const { payload, sha256 } = structuredClone(receipt);
  assert.deepEqual(Object.keys(receipt).sort(), ['payload', 'sha256']);
  assert.deepEqual(Object.keys(payload).sort(), ['externalRequests', 'harness', 'node', 'pins', 'program', 'runs', 'scope', 'summary']);
  assert.equal(hashJson(payload), sha256);
  assert.equal(payload.harness, harness());
  assert.equal(payload.scope, 'LAB_SELF_TEST_ONLY');
  assert.equal(payload.program, 'ISI-8/0.1.0');
  assert.equal(payload.externalRequests, 0);
  assert.match(payload.node, /^v24\./);
  assert.equal(payload.pins.length, 5);
  ['overlay-topics', 'wallet-toolbox-client', 'color-permission-module', 'sdk', 'templates']
    .forEach((name, i) => pin(payload.pins[i], '@bsv/' + name));
  assert.equal(payload.runs.length, 2);
  const distinct = new Set();
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  for (const attempt of payload.runs) {
    assert.deepEqual(Object.keys(attempt).sort(), ['facts', 'rows']);
    const { facts, rows } = attempt;
    assert.deepEqual(rows, evaluate(facts));
    const ids = [facts.issuance.deploy, facts.issuance.payment, facts.authority.deploy, facts.unavailable.txid, facts.proven.txid];
    if (facts.spentCredit.txid) ids.push(facts.spentCredit.txid);
    if (facts.return) ids.push(facts.return.txid);
    for (const id of ids) {
      assert.ok(!distinct.has(id));
      distinct.add(id);
    }
    for (const { outcome } of rows) summary[outcome]++;
  }
  assert.deepEqual(payload.summary, summary);
  return summary;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(verify(parseJson(readFileSync(process.argv[2]))));
}
