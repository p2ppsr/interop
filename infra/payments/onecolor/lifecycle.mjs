// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. No trusted service URL is supplied by a wallet caller.
// The lab directory models registration, trust and freshness at one height.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MerklePath, P2PKH, PrivateKey, Transaction } from '@bsv/sdk';
import { digest } from '../../../src/json.mjs';
import { assetBasket } from '@bsv/color-permission-module';
import { OneColor } from '@bsv/templates';
import { host, mintAndRetire } from './wallet.mjs';
import { Provider, point, question } from './provider.mjs';

const outpoints = response => response.outputs.map(row => {
  const tx = Transaction.fromBEEF(row.beef, row.txid);
  assert.equal(tx.id('hex'), row.txid);
  assert.ok(tx.outputs[row.outputIndex]);
  return point(tx, row.outputIndex);
});

function directory(primary, secondary) {
  const trusted = new Set([primary, secondary]);
  const registered = new Map();
  function lookup(q) {
    const services = registered.get(q.service);
    const responses = [...(services ?? [])].filter(([p, state]) => trusted.has(p) && state === 'current')
      .map(([p]) => p.lookup(q));
    if (!responses.length) throw new Error('No current provider');
    for (const answer of responses.slice(1)) {
      assert.deepEqual(outpoints(answer), outpoints(responses[0]), 'Disagreement');
    }
    return responses[0];
  }
  return {
    register(name, host, freshness = 'current') {
      if (!registered.has(name)) registered.set(name, new Map());
      registered.get(name).set(host, freshness);
    },
    remove(name, host) { registered.get(name).delete(host); },
    lookup
  };
}

export function queryBoundary(api, tx) {
  const id = tx.id('hex') + '_0', p = point(tx);
  const valid = question(id, [p]);
  const q = api.readColorQuestion(valid);
  const malformed = [
    { version: 2 }, { assetId: id.toUpperCase() }, { assetId: id + '0' },
    { topic: 'tm_color' }, { type: 'balance' }, { outpoints: [p, p] },
    { outpoints: [p + '0'] }, { outpoints: [id] },
    { outpoints: [p.slice(0, 65) + '4294967296'] }, { outpoints: [null] }
  ];
  for (const change of malformed) {
    assert.throws(() => api.readColorQuestion({ ...valid, query: { ...valid.query, ...change } }), /question/);
  }
  assert.throws(() => api.readColorQuestion({ ...valid, service: 'ls_color' }), /question/);
  const beef = tx.toAtomicBEEF();
  const current = [false, true, undefined, null, 0].map(spent =>
    api.answerColor(q, new Map([[p, { assetId: id, spent, beef }]])).outputs.length);
  assert.throws(() => api.answerColor(q, new Map([[p, { assetId: id, spent: false, beef: [0] }]])));
  return { rejectedQuestions: malformed.length + 1, corruptProofRejected: true, current };
}

// Two valid but incompatible signed deployments race for a single root.
// The lab serializes writes across connections and permits the other branch
// only after removing the winning leaf.
async function conflict(api, dir) {
  const key = PrivateKey.fromRandom();
  const funding = new Transaction();
  const script = new P2PKH().lock(key.toAddress());
  funding.addOutput({ satoshis: 200, lockingScript: script });
  const id = funding.id('hex');
  funding.merklePath = new MerklePath(125, [[{ offset: 0, hash: id, txid: true }]]);
  const roots = new Map([[id, funding]]);
  const path = join(dir, 'conflict.sqlite');
  const first = new Provider(path, api, roots), second = new Provider(path, api, roots);
  try {
    const deploy = async amount => {
      const tx = new Transaction();
      tx.addInput({ sourceTransaction: funding, sourceOutputIndex: 0,
        unlockingScriptTemplate: new P2PKH().unlock(key) });
      tx.addOutput({ satoshis: 7, lockingScript: new OneColor().lock(null, amount, key.toPublicKey().toHash()) });
      await tx.sign();
      return tx;
    };
    const a = await deploy(10n), b = await deploy(11n);
    await first.submit(['tm_color'], a.toAtomicBEEF());
    await assert.rejects(second.submit(['tm_color'], b.toAtomicBEEF()), /Already spent/);
    assert.equal(second.recorded(b.id('hex')), undefined);
    first.rewindLeaf(a.id('hex'));
    await second.submit(['tm_color'], b.toAtomicBEEF());
    assert.equal(first.recorded(a.id('hex')), undefined);
    assert.equal(first.recorded(b.id('hex')).id('hex'), b.id('hex'));
    return 1;
  } finally {
    first.close();
    second.close();
  }
}

async function replay(api, dir, roots, deploy, sent) {
  const file = join(dir, 'primary.sqlite');
  let first = new Provider(file, api, roots);
  const second = new Provider(join(dir, 'replica.sqlite'), api, roots);
  const id = deploy.id('hex') + '_0';
  const topic = 'tm_color_' + id;
  const q = question(id, [point(deploy), point(sent)]);
  const history = question(id, [point(deploy), point(sent)], true);
  const name = q.service;
  try {
    const discovery = deploy.toAtomicBEEF(), payment = sent.toAtomicBEEF();
    await assert.rejects(second.submit([topic], payment), /Missing parent/);
    assert.deepEqual(outpoints(second.lookup(history)), []);
    const receipt = await first.submit(['tm_color'], discovery);
    assert.deepEqual(receipt.tm_color.outputsToAdmit, [0]);
    first.close();
    first = new Provider(file, api, roots);
    assert.deepEqual(await first.submit(['tm_color'], discovery), receipt);
    await assert.rejects(first.submit([topic], discovery), /Replay topics changed/);
    await second.submit(['tm_color'], discovery);
    const discoverySet = directory(first, second);
    discoverySet.register(name, { lookup: () => assert.fail('Untrusted route invoked') });
    assert.throws(() => discoverySet.lookup(q), /No current/);
    discoverySet.register(name, first);
    discoverySet.register(name, second);
    assert.deepEqual(outpoints(discoverySet.lookup(q)), [point(deploy)]);
    const altered = Transaction.fromAtomicBEEF(payment);
    altered.outputs[0].satoshis++;
    await assert.rejects(first.submit([topic], altered.toAtomicBEEF()), /script|signature|spend|validate|NULLFAIL/i);
    assert.deepEqual(outpoints(first.lookup(q)), [point(deploy)]);
    const [one, two] = await Promise.all([first.submit([topic], payment), first.submit([topic], payment)]);
    assert.deepEqual(one, two);
    assert.deepEqual(one[topic].outputsToAdmit, [0, 1]);
    assert.deepEqual(outpoints(first.lookup(history)), [point(deploy), point(sent)]);
    assert.throws(() => discoverySet.lookup(q), /Disagreement/);
    discoverySet.register(name, second, 'stale');
    assert.deepEqual(outpoints(discoverySet.lookup(q)), [point(sent)]);
    await second.submit([topic], payment);
    discoverySet.register(name, second);
    discoverySet.remove(name, first);
    assert.deepEqual(outpoints(discoverySet.lookup(q)), [point(sent)]);
    discoverySet.remove(name, second);
    assert.throws(() => discoverySet.lookup(q), /No current/);
    assert.throws(() => first.rewindLeaf(deploy.id('hex')), /Child still present/);
    first.rewindLeaf(sent.id('hex'));
    assert.deepEqual(outpoints(first.lookup(q)), [point(deploy)]);
    assert.deepEqual(outpoints(first.lookup(history)), [point(deploy)]);
    discoverySet.register(name, first);
    discoverySet.register(name, second);
    assert.throws(() => discoverySet.lookup(q), /Disagreement/);
    assert.deepEqual(await first.submit([topic], payment), one);
    assert.deepEqual(outpoints(discoverySet.lookup(q)), [point(sent)]);
    const count = first.db.prepare('SELECT COUNT(*) AS n FROM txs').get().n;
    assert.equal(count, 2);
    return { missingParentRejected: true, invalidSpendRejected: true, reopen: true, duplicateRows: 0,
      competingSpendsRefused: await conflict(api, dir),
      history: 2, current: 1, disagreements: 2, failover: true, removal: true, rewind: true, restoredRows: count };
  } finally {
    first.close();
    second.close();
  }
}

export async function unavailable(api, toolbox, dir) {
  const roots = new Map();
  const db = new Provider(':memory:', api, roots);
  const journal = new DatabaseSync(join(dir, 'journal.sqlite'));
  journal.exec('CREATE TABLE state (k TEXT PRIMARY KEY, v TEXT)');
  const store = {
    get: async k => journal.prepare('SELECT v FROM state WHERE k=?').get(k)?.v,
    set: async (k, v) => { journal.prepare('INSERT OR REPLACE INTO state VALUES (?,?)').run(k, v); },
    delete: async k => { journal.prepare('DELETE FROM state WHERE k=?').run(k); },
    keys: async prefix => journal.prepare('SELECT k FROM state').all().map(r => r.k).filter(k => k.startsWith(prefix))
  };
  let checks = 0, restored = false;
  const deployments = new Set(), attempts = [];
  const unavailable = method => async (asset, points) => {
    if (restored) return db[method](asset, points);
    checks++;
    return { type: 'output-list', outputs: [] };
  };
  const client = await host({
    submit: async (topics, bytes) => {
      const tx = Transaction.fromAtomicBEEF(bytes);
      deployments.add(tx.id('hex'));
      attempts.push(digest(Uint8Array.from(bytes)));
      return db.submit(topics, bytes);
    },
    admission: unavailable('admission'), spendability: unavailable('spendability')
  }, roots, toolbox, store);
  try {
    let returned = false;
    try {
      await client.send(client);
      returned = true;
    } catch (error) {
      if (!/admi|pending|provider|overlay|discovery/i.test(error.message)) throw error;
    }
    assert.equal(deployments.size, 1);
    const [id] = deployments;
    const balance = await client.balance(id + '_0');
    const facts = { txid: id, checks, signed: deployments.size, returned, balance };
    if (!client.color.pendingDeployments || returned || balance !== 0) return facts;
    const stranger = await host(db, roots, toolbox, store);
    try {
      assert.deepEqual(await stranger.color.pendingDeployments(), []);
    } finally {
      await stranger.close();
    }
    const reopened = client.reopen();
    assert.deepEqual(await reopened.pendingDeployments(), [id]);
    restored = true;
    await Promise.all([reopened.retryDeployment(id), reopened.retryDeployment(id)]);
    await reopened.retryDeployment(id);
    assert.ok([1, 2].includes(attempts.length));
    assert.equal(new Set(attempts).size, 1);
    assert.deepEqual(await reopened.pendingDeployments(), []);
    assert.equal(deployments.size, 1);
    assert.equal(client.prompts.filter(p => p === 'color_send').length, 1);
    const faults = [];
    for (const fault of ['unseeded', 'missingHistory', 'cleanup', 'lost']) {
      faults.push(await recoveryCase(api, toolbox, fault));
    }
    return { ...facts, pendingAfterRestart: 1, foreignPending: 0, uniqueBEEF: 1,
      attempts: attempts.length, recovered: await client.balance(id + '_0'), faults };
  } finally {
    db.close();
    journal.close();
    await client.close();
  }
}

export async function lifecycle(api, toolbox, dir) {
  const roots = new Map();
  const db = new Provider(join(dir, 'wallet.sqlite'), api, roots);
  let fault = null, submits = 0;
  const provider = {
    admission: db.admission,
    submit: async (topics, beef) => {
      submits++;
      return db.submit(topics, beef);
    },
    spendability: async (asset, points) => {
      const reply = await db.spendability(asset, points);
      return fault ? fault(reply) : reply;
    }
  };
  const a = await host(provider, roots, toolbox);
  const b = await host(provider, roots, toolbox);
  const events = {};
  try {
    assert.notEqual(a.identity, b.identity);
    const version = (await a.manager.getVersion({}, 'lab.example')).version;
    assert.match(version, /~[A-Za-z0-9]+/);
    const { tx: deploy } = await a.send(a);
    const id = deploy.id('hex') + '_0';
    const issued = await a.balance(id);
    assert.equal(issued, 100);
    assert.equal(deploy.outputs[0].satoshis, 7);
    a.approved = false;
    await assert.rejects(a.send(b, id, 29n), /declined/);
    a.approved = true;
    assert.equal(await a.balance(id), issued);
    assert.equal(submits, 1);
    const { tx, remittance } = await a.send(b, id, 29n);
    const sent = await a.balance(id);
    assert.equal(sent, 71);
    assert.equal(OneColor.decode(tx.outputs[0].lockingScript).amount, 29n);
    assert.equal(OneColor.decode(tx.outputs[1].lockingScript).amount, 71n);
    events.issuance = { version, deploy: deploy.id('hex'), payment: tx.id('hex'), carrier: 7,
      identities: roots.size, issued, sent, declined: 1, senderPrompts: a.prompts.filter(p => p === 'color_send').length };
    events.query = queryBoundary(api, deploy);
    events.lifecycle = await replay(api, dir, roots, deploy, tx);
    const before = submits;
    const negatives = [
      [() => ({ type: 'output-list', outputs: [] }), /not admitted/],
      [answer => ({ ...answer, outputs: [...answer.outputs, ...answer.outputs] }), /twice/],
      [() => db.lookup(question(id, [point(deploy)], true)), /unrelated/],
      [() => ({ type: 'output-list', outputs: [{ beef: [0], outputIndex: 0 }] }), /invalid BEEF/],
      [() => { throw new Error('Unavailable'); }, /Unavailable/]
    ];
    for (const [modify, error] of negatives) {
      fault = modify;
      await assert.rejects(b.receive(tx, remittance), error);
      fault = null;
      assert.equal(await b.balance(id), 0);
    }
    await assert.rejects(b.receive(tx, { ...remittance, derivationSuffix: remittance.derivationPrefix }), /not locked/);
    assert.equal(await b.balance(id), 0);
    await assert.rejects(b.receive(tx, remittance, 'authority'), /role|basket/i);
    await assert.rejects(b.receive(tx, { ...remittance, tokenProofs: [] }), /field|member|instruction|proof/i);
    assert.equal(await b.balance(id), 0);
    assert.equal(before, submits);
    events.receiptChecks = { refused: negatives.length + 3, credited: 0, submissions: 0 };
    const received = await b.receive(tx, remittance);
    assert.equal(received.accepted, true);
    const stored = (await b.db.db.getAll('outputs')).find(row => row.txid === tx.id('hex') && row.vout === 0);
    assert.deepEqual(Array.from(stored.lockingScript), tx.outputs[0].lockingScript.toBinary());
    const listing = await b.wallet.listOutputs({ basket: assetBasket(id, 'value'), include: 'locking scripts' });
    assert.equal(listing.outputs.length, 1);
    const inline = stored.lockingScript.length;
    const listed = (listing.outputs[0].lockingScript ?? '').length / 2;
    try {
      const amount = await b.balance(id);
      assert.equal(amount, 29);
      assert.equal(listed, inline);
      const retry = await b.receive(tx, remittance);
      assert.equal(retry.isMerge, true);
      assert.equal(await b.balance(id), 29);
      const retried = await b.wallet.listOutputs({ basket: assetBasket(id, 'value') });
      assert.equal(retried.totalOutputs, 1);
      events.credit = { inline, listed, credited: amount, replay: 29, rows: retried.totalOutputs };
    } catch (error) {
      if (!/omitted a locking script/.test(error.message) || listed !== 0) throw error;
      events.credit = { inline, listed, error: 'MISSING_INLINE_SCRIPT' };
      return events;
    }
    const back = await b.send(a, id, 9n);
    assert.equal((await a.receive(back.tx, back.remittance)).accepted, true);
    const final = [await a.balance(id), await b.balance(id)];
    assert.deepEqual(final, [80, 20]);
    const selected = [point(tx), point(tx, 1), point(back.tx), point(back.tx, 1)];
    assert.deepEqual(outpoints(await db.spendability(id, selected)), selected.slice(1));
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM txs').get().n, 3);
    events.return = { txid: back.tx.id('hex'), final, txs: 3, liveOutputs: 3 };
    return events;
  } finally {
    db.close();
    await Promise.all([a.close(), b.close()]);
  }
}

// New wallets and provider per attempt. An authority has no value balance.
export async function authority(api, toolbox) {
  const roots = new Map();
  const db = new Provider(':memory:', api, roots);
  const a = await host(db, roots, toolbox), b = await host(db, roots, toolbox);
  try {
    const { tx } = await a.send(a, undefined, 0n);
    const id = tx.id('hex') + '_0';
    const inventory = await a.manager.listOutputs({ basket: 'p color assets' }, 'lab.example');
    assert.equal(inventory.totalOutputs, 1);
    assert.equal(inventory.outputs[0].outpoint, point(tx));
    assert.equal(await a.balance(id, true), 1);
    assert.equal(await a.balance(id), 0);
    const transfer = await a.send(b, id, 0n);
    const receipt = await b.receive(transfer.tx, transfer.remittance, 'authority');
    assert.equal(receipt.accepted, true);
    assert.equal(await a.balance(id, true), 0);
    const facts = { deploy: tx.id('hex'), authority: 1, value: 0, remaining: 0 };
    try {
      const received = await b.balance(id, true);
      const receivedValue = await b.balance(id);
      const retired = await mintAndRetire(b, id);
      return { ...facts, received, receivedValue, ...retired };
    } catch (error) {
      if (!/omitted a locking script/.test(error.message)) throw error;
      return { ...facts, error: 'MISSING_INLINE_SCRIPT' };
    }
  } finally {
    db.close();
    await Promise.all([a.close(), b.close()]);
  }
}

// The publishing call and the local credit have separate failure points.
// Every retry uses a new module around the same wallet and journal.
async function recoveryCase(api, toolbox, fault) {
  const roots = new Map();
  const db = new Provider(':memory:', api, roots);
  const state = new Map();
  let recovering = false;
  const store = {
    get: async k => state.get(k),
    set: async (k, v) => { state.set(k, v); },
    keys: async prefix => [...state.keys()].filter(k => k.startsWith(prefix)),
    delete: async k => {
      if (fault === 'cleanup' && !recovering) throw new Error('Cleanup unavailable');
      state.delete(k);
    }
  };
  const attempts = [];
  const ids = new Set();
  const client = await host({
    submit: async (topics, bytes) => {
      ids.add(Transaction.fromAtomicBEEF(bytes).id('hex'));
      attempts.push(digest(Uint8Array.from(bytes)));
      if (!recovering && fault === 'unseeded') {
        return { tm_color: { outputsToAdmit: [0], coinsToRetain: [] } };
      }
      const receipt = await db.submit(topics, bytes);
      if (!recovering && fault === 'lost') throw new Error('Response lost');
      return receipt;
    },
    spendability: db.spendability,
    admission: async (asset, points) => !recovering && fault === 'missingHistory'
      ? { type: 'output-list', outputs: [] } : db.admission(asset, points)
  }, roots, toolbox, store);
  try {
    try {
      await client.send(client);
    } catch (error) {
      if (!/pending|cleanup|response lost|admission|discovery/i.test(error.message)) throw error;
    }
    assert.equal(ids.size, 1);
    const [txid] = ids;
    const asset = txid + '_0';
    const original = await client.balance(asset);
    const before = attempts.length;
    recovering = true;
    const reopened = client.reopen();
    const pending = (await reopened.pendingDeployments()).includes(txid);
    if (pending) await reopened.retryDeployment(txid);
    assert.equal(ids.size, 1);
    assert.equal(new Set(attempts).size, 1);
    assert.equal(client.prompts.filter(p => p === 'color_send').length, 1);
    assert.deepEqual(await reopened.pendingDeployments(), []);
    const recovered = await client.balance(asset);
    return { fault, original, pending, before, resubmits: attempts.length - before, recovered };
  } finally {
    await client.close();
    db.close();
  }
}
