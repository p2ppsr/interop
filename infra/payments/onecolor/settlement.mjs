// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Known local headers only. Merkle paths deliberately
// replace bulky ancestry for a proven subject. Membership remains separate.
import assert from 'node:assert/strict';
import { MerklePath, Transaction } from '@bsv/sdk';
import { Provider } from './provider.mjs';
import { host } from './wallet.mjs';

export async function proven(api) {
  const roots = new Map();
  const db = new Provider(':memory:', api, roots);
  let admit = false;
  const provider = {
    admission: db.admission, submit: db.submit,
    spendability: async (asset, points) => admit ? db.spendability(asset, points) : { type: 'output-list', outputs: [] }
  };
  const a = await host(db, roots), b = await host(provider, roots);
  try {
    const issue = await a.send(a);
    const id = issue.tx.id('hex') + '_0';
    const { tx, remittance } = await a.send(b, id, 29n);
    const txid = tx.id('hex');
    const leaf = Transaction.fromBinary(tx.toBinary());
    const height = 158;
    leaf.merklePath = new MerklePath(height, [[{ offset: 0, hash: txid, txid: true }]]);
    const subject = Transaction.fromAtomicBEEF(leaf.toAtomicBEEF());
    assert.equal(subject.id('hex'), txid);
    assert.ok(subject.inputs.length > 0 && subject.inputs.every(i => !i.sourceTransaction));
    const refused = [];
    for (const failure of ['missingHeader', 'wrongRoot', 'unadmitted']) {
      if (failure === 'wrongRoot') {
        const wrong = issue.tx.id('hex');
        roots.set(wrong, { merklePath: { blockHeight: height } });
      }
      if (failure === 'unadmitted') {
        roots.delete(issue.tx.id('hex'));
        roots.set(txid, leaf);
      }
      admit = failure !== 'unadmitted';
      await assert.rejects(b.receive(subject, remittance));
      assert.equal(await b.balance(id), 0);
      refused.push(failure);
    }
    admit = true;
    try {
      const receipt = await b.receive(subject, remittance);
      assert.equal(receipt.accepted, true);
      assert.equal(await b.balance(id), 29);
      const back = await b.send(a, id, 9n);
      assert.equal((await a.receive(back.tx, back.remittance)).accepted, true);
      return { txid, refused, credited: 29, afterReturn: [await a.balance(id), await b.balance(id)] };
    } catch (error) {
      if (/lacks its source or unlocking script/.test(error.message)) return { txid, refused, error: 'MISSING_SOURCE' };
      if (/omitted a locking script/.test(error.message)) return { txid, refused, error: 'MISSING_INLINE_SCRIPT' };
      throw error;
    }
  } finally {
    await a.close();
    await b.close();
    db.close();
  }
}

// The credit already committed and its coin was then spent. A missing
// final journal write must not recreate the coin or trigger a new issuance.
export async function spentCredit(api) {
  const state = new Map(), roots = new Map();
  const db = new Provider(':memory:', api, roots);
  let interrupt = false, credits = 0;
  const store = {
    get: async k => state.get(k),
    keys: async prefix => [...state.keys()].filter(k => k.startsWith(prefix)),
    set: async (k, v) => {
      if (interrupt) throw new Error('Final write interrupted');
      state.set(k, v);
    },
    delete: async k => { state.delete(k); }
  };
  const a = await host(db, roots, undefined, store);
  const b = await host(db, roots);
  try {
    if (!a.color.pendingDeployments) return { error: 'NO_DEPLOYMENT_RETRY' };
    const credit = a.wallet.internalizeAction.bind(a.wallet);
    a.wallet.internalizeAction = async (...args) => {
      const result = await credit(...args);
      credits++;
      interrupt = true;
      return result;
    };
    let interrupted = false;
    try {
      await a.send(a);
    } catch (error) {
      if (!/complete|write interrupted|storage failed/i.test(error.message)) throw error;
      interrupted = true;
    }
    interrupt = false;
    if (!interrupted) return { error: 'NO_COMPLETION_WRITE' };
    const reopened = a.reopen();
    const pending = await reopened.pendingDeployments();
    assert.equal(pending.length, 1);
    const [txid] = pending;
    const id = txid + '_0';
    assert.equal(await a.balance(id), 100);
    await a.send(b, id, 29n);
    assert.equal(await a.balance(id), 71);
    try {
      await reopened.retryDeployment(txid);
    } catch (error) {
      if (!/pending|not spendable/i.test(error.message)) throw error;
      return { txid, credits, error: 'SPENT_CREDIT_PENDING' };
    }
    assert.deepEqual(await reopened.pendingDeployments(), []);
    return { txid, credits, available: await a.balance(id), txs: db.db.prepare('SELECT COUNT(*) AS n FROM txs').get().n };
  } finally {
    await a.close();
    await b.close();
    db.close();
  }
}
