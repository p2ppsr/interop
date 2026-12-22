// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Synthetic parents have no inputs and cannot be spent on a network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { CompletedProtoWallet, KeyDeriver, LockingScript, P2PKH, PrivateKey, Spend, Transaction, UnlockingScript } from '@bsv/sdk';

const lock = new P2PKH();
export const amount = 731;
export const identity = key => key.toPublicKey().toString();
export const party = seed => new PrivateKey(seed);
export function probe(binary, operation, key, peer, body) {
  const input = JSON.stringify({ operation, fixture: key.toHex().padStart(64, '0'), peer, body });
  return JSON.parse(execFileSync(binary, [], { input, timeout: 10_000 }));
}

export function checkSpend(child, parent, index) {
  assert.equal(child.inputs.length, 1);
  const input = child.inputs[0];
  const sourceTXID = parent.id('hex');
  assert.equal(input.sourceTXID ?? input.sourceTransaction.id('hex'), sourceTXID);
  assert.equal(input.sourceOutputIndex, index);
  const { satoshis, lockingScript } = parent.outputs[index];
  assert.ok(child.outputs.reduce((sum, out) => sum + out.satoshis, 0) < satoshis);
  assert.ok(new Spend({
    sourceTXID, sourceOutputIndex: index, sourceSatoshis: satoshis, lockingScript,
    transactionVersion: child.version, otherInputs: [], inputIndex: 0,
    unlockingScript: input.unlockingScript, outputs: child.outputs,
    inputSequence: input.sequence ?? 0xffffffff, lockTime: child.lockTime
  }).validate());
}

export function wallet(key, ledger = []) {
  let parent, pending;
  const state = { created: 0, signed: 0, attempted: 0, credits: ledger };
  const reference = 'bGFiLXNpZ25hYmxl';
  return Object.assign(new CompletedProtoWallet(key), {
    state,
    getNetwork: async () => ({ network: 'testnet' }),
    async createAction(args) {
      state.created++;
      parent = new Transaction();
      parent.addOutput({ satoshis: amount + 1, lockingScript: lock.lock(key.toAddress()) });
      pending = new Transaction();
      pending.addInput({ sourceTransaction: parent, sourceOutputIndex: 0, unlockingScript: new UnlockingScript([]) });
      for (const out of args.outputs) {
        pending.addOutput({ satoshis: out.satoshis, lockingScript: LockingScript.fromHex(out.lockingScript) });
      }
      return { signableTransaction: { reference, tx: pending.toAtomicBEEF() } };
    },
    async abortAction() { return { aborted: true }; },
    async signAction(args) {
      assert.equal(args.reference, reference);
      state.signed++;
      pending.inputs[0].unlockingScript = await lock.unlock(key).sign(pending, 0);
      checkSpend(pending, parent, 0);
      state.original = pending;
      return { tx: pending.toAtomicBEEF(), txid: pending.id('hex') };
    },
    async internalizeAction(args) {
      state.attempted++;
      const payment = Transaction.fromAtomicBEEF(args.tx);
      const { outputIndex, paymentRemittance } = args.outputs[0];
      const { derivationPrefix, derivationSuffix, senderIdentityKey: sender } = paymentRemittance;
      assert.equal(payment.outputs[outputIndex].satoshis, amount);
      checkSpend(payment, payment.inputs[0].sourceTransaction, 0);
      const childKey = new KeyDeriver(key).derivePrivateKey([2, '3241645161d8'],
        derivationPrefix + ' ' + derivationSuffix, sender);
      const child = new Transaction();
      child.addInput({ sourceTransaction: payment, sourceOutputIndex: outputIndex });
      child.addOutput({ satoshis: amount - 1, lockingScript: lock.lock(key.toAddress()) });
      child.inputs[0].unlockingScript = await lock.unlock(childKey).sign(child, 0);
      checkSpend(child, payment, outputIndex);
      ledger.push({ network: 'test', recipient: identity(key), sender, outputIndex, txid: payment.id('hex'), amount });
      return { accepted: true };
    }
  });
}

export function journal() {
  const records = new Map();
  const pending = new Map();
  return {
    reserve({ id }) {
      if (records.has(id)) return false;
      records.set(id, undefined);
      return true;
    },
    checkpoint(row) { pending.set(row.id, structuredClone(row)); },
    loadCheckpoint(id) { return structuredClone(pending.get(id)); },
    save(row) { records.set(row.id, structuredClone(row)); },
    load(id) { return structuredClone(records.get(id)); }
  };
}
