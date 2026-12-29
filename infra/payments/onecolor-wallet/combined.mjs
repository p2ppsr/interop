// SPDX-License-Identifier: Apache-2.0
// Compare actual app operations through the local CPM, permission manager,
// Toolbox and IndexedDB. All observed broadcast requests stay in the fixture.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { canonical } from '../../../src/json.mjs';
import { registerHooks } from 'node:module';
import * as installed from '@bsv/wallet-toolbox-client';
import { packed } from '../onecolor/packages.mjs';
import { checkpointCalls } from './transfer.mjs';
import { load } from './source.mjs';
import { combinedReceipt, verify } from './verify.mjs';

const [left, right, repo, archive, sha, output] = process.argv.slice(2);
assert(output && /^[0-9a-f]{64}$/.test(sha), 'Expected left, right, overlay checkout, Toolbox archive, SHA-256 and output');
globalThis.fetch = () => { throw Error('Network request outside the lab'); };
const m = await load('left', left, true);
const b = await load('right', right, true);
// The component control intentionally retains its earlier dependency tree.
// Resolve its shared host and the packed client against this wallet lock.
const component = new URL('../onecolor/', import.meta.url).href;
const bindings = new Set(['@bsv/sdk', '@bsv/templates', '@bsv/color-permission-module',
  '@bsv/wallet-toolbox-client', 'fake-indexeddb/auto']);
registerHooks({ resolve(name, context, next) {
  if (context.parentURL?.startsWith(component) && bindings.has(name)) {
    return next(name, { ...context, parentURL: import.meta.url });
  }
  return next(name, context);
} });
const { host } = await import('../onecolor/wallet.mjs');
const { commit, loadCandidate, Provider, sourceHash } = await import('../onecolor/provider.mjs');
const overlay = await loadCandidate(repo);
const candidate = await packed('@bsv/wallet-toolbox-client', archive, sha);
// Emulate only the host bindings. The lab origin and local permission strategy
// never stand in for a native consent, credential or broadcast review.
function desktop(subject) {
  const call = fn => args => subject.manager[fn](args, 'lab.example');
  return {
    ...checkpointCalls(), getPublicKey: args => subject.wallet.getPublicKey(args, 'lab.example'),
    createAction: call('createAction'), internalizeAction: call('internalizeAction'), listOutputs: call('listOutputs')
  };
}

async function round(source, target, api) {
  const roots = new Map(), db = new Provider(':memory:', overlay, roots);
  const a = await host(db, roots, api), b = await host(db, roots, api);
  const sender = desktop(a), receiver = desktop(b);
  const evidence = { issuer: source.name, recipient: target.name };
  try {
    for (const subject of [a, b]) {
      assert(subject.color instanceof source.cpm.ColorPermissionModule);
      assert(subject.manager instanceof api.WalletPermissionsManager);
    }
    const issued = await source.actions.issueOrSend(sender, a.identity, '100');
    const id = issued.id;
    evidence.supply = await a.balance(id);
    const sent = await source.actions.issueOrSend(sender, a.identity, '29', { holding: issued, recipient: b.identity });
    evidence.change = await a.balance(id);
    const credit = await target.actions.receive(receiver, b.identity, db, sent.code);
    evidence.accepted = Number(credit.units);
    assert.equal(credit.txid, sent.txid);
    try {
      evidence.available = await b.balance(id);
    } catch (error) {
      if (error.message !== 'BRC-207: the wallet omitted a locking script') throw error;
      return { ...evidence, reason: 'RECEIVED_LOCKING_SCRIPT_MISSING' };
    }
    const [holding] = await target.actions.holdings(receiver);
    assert.equal(holding.id, id);
    evidence.inventory = Number(holding.units);
    const refund = await target.actions.issueOrSend(receiver, b.identity, '9', { holding, recipient: a.identity });
    const received = await source.actions.receive(sender, a.identity, db, refund.code);
    assert.equal(received.txid, refund.txid);
    evidence.afterReturn = [await a.balance(id), await b.balance(id)];
    return evidence;
  } finally {
    await a.close();
    await b.close();
    db.close();
  }
}

const layers = {};
for (const [name, api] of [['published', installed], ['candidate', candidate.api]]) {
  layers[name] = [await round(m, b, api), await round(b, m, api)];
}
const report = combinedReceipt({ commit, sourceHash }, candidate.pin, layers);
const summary = verify(report);
writeFileSync(output, canonical(report) + '\n', { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ claim: report.claim, layers: summary }));
