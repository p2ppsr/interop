// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Hold the fixture's independent BSV deposit until after
// the first return attempt. Token receipts and fee selection use real wallets.
import assert from 'node:assert/strict';
import * as topics from '@bsv/overlay-topics';
import * as toolbox from '@bsv/wallet-toolbox-client';
import { assetBasket } from '@bsv/color-permission-module';
import { Provider, point } from '../provider.mjs';
import { host } from '../wallet.mjs';

async function receive(issuer, recipient) {
  const issued = await issuer.send(issuer);
  const asset = issued.tx.id('hex') + '_0';
  const { tx, remittance } = await issuer.send(recipient, asset, 17n);
  assert.equal((await recipient.receive(tx, remittance)).accepted, true);
  assert.equal(await recipient.balance(asset), 17);
  assert.equal(await issuer.balance(asset), 83);
  return { asset, input: point(tx) };
}

export async function exercise(fault) {
  const needsDeposit = fault === 'fees' || fault === 'concurrent';
  const roots = new Map();
  const db = new Provider(':memory:', topics, roots);
  const issuer = await host(db, roots);
  let deposit;
  class DeferredFunding extends toolbox.Wallet {
    async internalizeAction(...args) {
      if (args[0].description === 'Local receipt') {
        deposit = () => super.internalizeAction(...args);
        return;
      }
      return super.internalizeAction(...args);
    }
  }
  const recipient = await host(db, roots, needsDeposit ? { ...toolbox, Wallet: DeferredFunding } : toolbox);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let held;
  try {
    const first = await receive(issuer, recipient);
    const other = fault === 'concurrent' ? await receive(issuer, recipient) : undefined;
    const { asset, input } = first;
    const observed = [];
    const inspect = async () => {
      const { outputs } = await recipient.wallet.listOutputs({ basket: assetBasket(asset, 'value') });
      const state = await db.spendability(asset, [input]);
      const provider = state.outputs.length;
      const available = await recipient.balance(asset);
      observed.push({ available, provider, wallet: outputs.filter(o => o.spendable).map(o => o.outpoint) });
    };
    const calls = [], signatures = [];
    const raw = recipient.wallet.createAction.bind(recipient.wallet);
    const sign = recipient.wallet.signAction.bind(recipient.wallet);
    recipient.wallet.signAction = async (...args) => {
      const tx = await sign(...args);
      signatures.push(tx.txid);
      return tx;
    };
    recipient.wallet.createAction = async (...args) => {
      const selected = args[0].inputs.map(item => item.outpoint);
      assert.equal(selected.length, 1);
      const request = { input: selected[0] };
      calls.push(request);
      if (request.input === other?.input) {
        assert.equal(calls.length, 1, 'Another call claimed the held asset');
        entered.resolve();
        await release.promise;
      }
      if (fault === 'ambiguous' && calls.length === 1) {
        request.result = 'unobserved';
        throw Error('No creation response');
      }
      let result;
      try {
        result = await raw(...args);
      } catch (error) {
        assert.equal(error.code, 'WERR_INSUFFICIENT_FUNDS');
        request.result = error.code;
        throw error;
      }
      assert.ok(result.signableTransaction?.reference);
      request.result = 'signable';
      if (fault === 'lostSignable' && calls.length === 1) throw Error('No creation response');
      return result;
    };
    const send = item => recipient.send(issuer, item.asset, 17n);
    const blocked = async item => assert.rejects(send(item), /BRC-207: insufficient spendable balance/);
    const accept = async item => {
      const { tx, remittance } = await item;
      assert.equal((await issuer.receive(tx, remittance)).accepted, true);
      return tx.id('hex');
    };
    await inspect();
    if (other) {
      held = send(other);
      await Promise.race([entered.promise, held.then(() => assert.fail('Premature send'))]);
    }
    if (needsDeposit) {
      await assert.rejects(send(first), { code: 'WERR_INSUFFICIENT_FUNDS' });
    } else {
      await assert.rejects(send(first), /No creation response/);
    }
    await inspect();
    if (needsDeposit) {
      assert.equal((await deposit()).accepted, true);
      await inspect();
    }
    if (other) {
      await blocked(other);
      release.resolve();
      await accept(held);
      assert.equal(await issuer.balance(other.asset), 100);
      assert.equal(await recipient.balance(other.asset), 0);
    }
    let retry;
    try {
      retry = await accept(send(first));
    } catch (error) {
      if (!/BRC-207: insufficient spendable balance/.test(error.message)) throw error;
      retry = 'excluded';
    }
    await inspect();
    const spends = db.db.prepare('SELECT child FROM spends WHERE point=?');
    const child = item => spends.get(item.input)?.child ?? null;
    return { fault, first, ...(other ? { other } : {}), observed, calls, retry, signatures,
      issuer: await issuer.balance(asset), children: [child(first), ...(other ? [child(other)] : [])],
      posts: recipient.recorded, transactions: db.db.prepare('SELECT COUNT(*) AS n FROM txs').get().n };
  } finally {
    release.resolve();
    await held?.catch(() => {});
    await recipient.close();
    await issuer.close();
    db.close();
  }
}
