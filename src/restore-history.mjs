// SPDX-License-Identifier: Apache-2.0
import { equal, parseJson } from './json.mjs';

// Supplemental ISI-3 check for a controlled, completed-deposit fixture.
// Compare provider-local joins by action reference. A transaction hash alone
// cannot identify an action if several history rows carry the same bytes.
function project(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 8 * 1024 * 1024) throw Error();
  const { user, tables } = parseJson(bytes);
  const id = n => Number.isSafeInteger(n) && n > 0;
  const hash = s => {
    if (typeof s !== 'string' || !/^[\da-fA-F]{64}$/.test(s)) throw Error();
    return s.toLowerCase();
  };
  if (!id(user.userId) || typeof user.identityKey !== 'string' ||
      !/^0[23][\da-fA-F]{64}$/.test(user.identityKey)) throw Error();
  const { transactions, outputs, provenTxs } = tables;
  for (const rows of [transactions, outputs, provenTxs]) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 4096) throw Error();
  }
  const proofs = new Map();
  for (const row of provenTxs) {
    if (!id(row.provenTxId) || proofs.has(row.provenTxId)) throw Error();
    proofs.set(row.provenTxId, hash(row.txid));
  }
  const actions = new Map(), references = new Set(), counts = new Map();
  for (const row of transactions) {
    const { transactionId, reference, provenTxId } = row;
    const txid = hash(row.txid);
    if (row.userId !== user.userId || !id(transactionId) || actions.has(transactionId) ||
        row.status !== 'completed' || typeof reference !== 'string' || !reference.trim() ||
        references.has(reference) || proofs.get(provenTxId) !== txid) throw Error();
    references.add(reference);
    counts.set(txid, (counts.get(txid) ?? 0) + 1);
    actions.set(transactionId, { reference, txid });
  }
  const coins = new Map(), ids = new Set();
  let exercised = false;
  for (const row of outputs) {
    const parent = actions.get(row.transactionId);
    const txid = hash(row.txid);
    if (!parent || txid !== parent.txid || row.userId !== user.userId ||
        !id(row.outputId) || ids.has(row.outputId) || !id(row.satoshis) ||
        !Number.isSafeInteger(row.vout) || row.vout < 0 || row.vout > 0xffffffff ||
        row.spendable !== true || row.spentBy != null) throw Error();
    const point = txid + ':' + row.vout;
    if (coins.has(point)) throw Error();
    ids.add(row.outputId);
    coins.set(point, { parent: parent.reference, satoshis: row.satoshis });
    if (counts.get(txid) > 1) exercised = true;
  }
  if (!exercised) throw Error();
  return {
    identity: user.identityKey.toLowerCase(),
    actions: Object.fromEntries([...actions.values()].map(row => [row.reference, row.txid])),
    coins: Object.fromEntries(coins)
  };
}

// Both inputs are independent UTF-8 JSON snapshots. Return no wallet fields.
// Invalid setup must never be mistaken for a successful empty restore.
export function compareRestoreHistory(source, reopened) {
  const report = { claim: 'LAB_SELF_TEST_ONLY', outcome: 'BLOCKED' };
  let expected;
  try {
    expected = project(source);
  } catch {
    return report;
  }
  if (reopened == null) return report;
  try {
    if (equal(expected, project(reopened))) return { ...report, outcome: 'PASS' };
  } catch {
    // A supplied restore with missing or inconsistent relations is a failure.
  }
  return { ...report, outcome: 'FAIL' };
}
