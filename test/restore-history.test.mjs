// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRestoreHistory } from '../src/restore-history.mjs';

const bytes = x => Buffer.from(JSON.stringify(x));
const txid = 'ad'.repeat(32);
function fixture(k) {
  const userId = k + 1;
  const action = { userId, txid, status: 'completed', provenTxId: k + 4 };
  return {
    user: { userId, identityKey: '02' + 'ac'.repeat(32) },
    tables: {
      provenTxs: [{ txid, provenTxId: k + 4 }],
      transactions: [
        { ...action, transactionId: k + 2, reference: 'older' },
        { ...action, transactionId: k + 3, reference: 'deposit' }
      ],
      outputs: [{ userId, outputId: k + 5, transactionId: k + 3, txid, vout: 0, satoshis: 317, spendable: true }]
    }
  };
}
const original = bytes(fixture(0));

test('preserve the reference and proof relationship across storage IDs, row order and hex case', () => {
  const copy = fixture(10);
  copy.tables.transactions.reverse();
  copy.tables.transactions[0].txid = txid.toUpperCase();
  copy.tables.outputs[0].txid = txid.toUpperCase();
  assert.deepEqual(compareRestoreHistory(original, bytes(copy)), { claim: 'LAB_SELF_TEST_ONLY', outcome: 'PASS' });
});

for (const [name, change] of Object.entries({
  'unchanged amount and outpoint attached to the wrong action': t => { t.outputs[0].transactionId = 12; },
  'lost sibling reference': t => t.transactions.shift(),
  'reused reference': t => { t.transactions[1].reference = 'older'; },
  'ambiguous local ID': t => { t.transactions[0].transactionId = 13; },
  'wrong owner': t => { t.outputs[0].userId = 1; },
  'foreign proof': t => { t.provenTxs[0].txid = '00'.repeat(32); },
  'unlinked proof': t => { t.transactions[1].provenTxId = 777; },
  'duplicated outpoint': t => t.outputs.push({ ...t.outputs[0], outputId: 99 }),
  'missing parent': t => { t.outputs[0].transactionId = 21; },
  'wrong output hash': t => { t.outputs[0].txid = 'bc'.repeat(32); },
  'reserved output': t => { t.outputs[0].spentBy = 12; },
  'unavailable output': t => { t.outputs[0].spendable = false; },
  'different value': t => { t.outputs[0].satoshis++; }
})) test(name, () => {
  const copy = fixture(10);
  change(copy.tables);
  assert.equal(compareRestoreHistory(original, bytes(copy)).outcome, 'FAIL');
});

test('an absent observation or a source without same-transaction siblings cannot pass', () => {
  const empty = fixture(0);
  empty.tables.transactions.shift();
  assert.equal(compareRestoreHistory(original).outcome, 'BLOCKED');
  assert.equal(compareRestoreHistory(bytes(empty), original).outcome, 'BLOCKED');
  assert.equal(compareRestoreHistory(original, Buffer.from('{}')).outcome, 'FAIL');
});
