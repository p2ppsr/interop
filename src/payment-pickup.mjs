// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { hashJson } from './json.mjs';
import { UnsupportedRoute } from './payment-routing.mjs';

// One optional, isolated PAY-04 observation. The collector owns the services,
// authentication, signature verification and teardown. This runs no wallet.
const fields = [
  'original', 'reviewedDebit', 'debits', 'created', 'submitted', 'stored', 'before',
  'read', 'imports', 'network', 'receipts', 'verified', 'sender', 'acks', 'remaining',
  'fresh', 'restart', 'probe'
].sort();

// One payment has a small, fixed observation budget. Reject accessors,
// cycles and hidden fields before cloning or hashing collector data.
function snapshot(value) {
  let remaining = 256;
  function check(node, depth) {
    if (--remaining < 0 || depth > 8) throw Error();
    if (typeof node === 'string' && node.length > 128) throw Error();
    if (!node || typeof node !== 'object') return;
    const array = Array.isArray(node);
    const prototype = Object.getPrototypeOf(node);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw Error();
    const keys = Reflect.ownKeys(node);
    if (keys.length > 32 || (array && keys.length !== node.length + 1)) throw Error();
    for (const [i, key] of keys.entries()) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > 32 || (array && key !== String(i))) throw Error();
      const entry = Object.getOwnPropertyDescriptor(node, key);
      if (!entry?.enumerable || !Object.hasOwn(entry, 'value')) throw Error();
      check(entry.value, depth + 1);
    }
  }
  check(value, 0);
  const trace = structuredClone(value);
  return { trace, traceSha256: hashJson(trace) };
}

function checkOriginal(original, amount) {
  assert.ok(original, 'missing original payment');
  assert.ok(typeof original.outpoint === 'string' && /^[a-f0-9]{64}:(0|[1-9][0-9]{0,9})$/.test(original.outpoint),
    'invalid outpoint');
  assert.ok(Number(original.outpoint.split(':')[1]) <= 0xffffffff, 'invalid output index');
  assert.ok(typeof original.scope === 'string' && /^[a-f0-9]{64}$/.test(original.scope), 'missing payment scope');
  assert.deepEqual(original, { outpoint: original.outpoint, amount, scope: original.scope }, 'wrong payment value or shape');
}

function inspect({ amount, pickup, receipt, ack }, trace) {
  assert.deepEqual(Object.keys(trace ?? {}).sort(), fields, 'missing or unexpected observation');
  const original = trace.original;
  checkOriginal(original, amount);
  const { outpoint } = original;
  assert.ok(Number.isSafeInteger(trace.reviewedDebit) && trace.reviewedDebit >= amount, 'invalid approved total');
  assert.deepEqual(trace.debits, [trace.reviewedDebit], 'wallet debit differs from approval');
  assert.deepEqual(trace.created, [outpoint], 'new or missing original');
  assert.deepEqual(trace.submitted, [outpoint], 'unexpected submission');
  assert.deepEqual(trace.stored, [original], 'missing or changed handoff');
  assert.deepEqual(trace.before, { credits: [], available: 0 }, 'recipient already funded');

  const empty = pickup === 'no-pickup';
  const credited = pickup === 'unmined';
  const delivered = empty ? [] : [original];
  assert.deepEqual(trace.read, { authenticated: true, notices: delivered }, 'wrong authenticated pickup');
  assert.deepEqual(trace.imports, delivered, 'wrong or repeated import');
  if (credited) {
    const status = trace.network?.status;
    assert.ok(['ACCEPTED_BY_NETWORK', 'SEEN_ON_NETWORK', 'SEEN_MULTIPLE_NODES'].includes(status),
      'missing unmined network acceptance');
    assert.deepEqual(trace.network, { outpoint, status }, 'network verdict concerns a different transaction');
  } else if (empty) {
    assert.equal(trace.network, null, 'unexpected recipient network verdict');
  } else {
    assert.deepEqual(trace.network, { outpoint, status: 'RECEIVED' }, 'missing intake-only control');
  }

  // A receipt is independent of deletion and a lost response is not proof
  // of delivery. Observe the sender, issuer and refreshed inbox separately.
  const requested = receipt !== 'none';
  const verified = receipt === 'verified' || receipt === 'reply-lost';
  assert.deepEqual(trace.receipts, requested ? [{
    payment: original, afterCredit: true, fee: 0, reply: receipt === 'verified' ? 'confirmed' : 'unknown'
  }] : [], 'wrong receipt submission');
  assert.deepEqual(trace.verified, verified ? [original] : [], 'wrong sender receipt evidence');
  assert.equal(trace.sender, verified ? 'received' : 'submitted', 'unsupported sender status');
  assert.deepEqual(trace.acks, ack === 'none' ? [] : [{ payment: original, afterCredit: true, result: ack }],
    'wrong relay acknowledgement');
  const remaining = ack === 'cleared' ? [] : delivered;
  assert.deepEqual(trace.remaining, remaining, 'wrong remaining notice');
  if (!credited) {
    assert.deepEqual(trace.fresh, { credits: [], available: 0 }, 'uncollected or deferred payment credited');
    assert.equal(trace.probe, null, 'unexpected spend probe');
    assert.equal(trace.restart, null, 'unexpected restart');
    return;
  }

  const state = { credits: [original], spendable: [outpoint], available: amount, unmined: true };
  assert.deepEqual(trace.fresh, state, 'credit unavailable before mining');
  assert.deepEqual(trace.restart, {
    reopened: true, read: { authenticated: true, notices: remaining }, ...state,
    actionable: false, imports: 0, receiptWrites: 0, acknowledgements: 0
  }, 'credit or passive pickup changed on restart');
  assert.deepEqual(trace.probe, {
    inputs: [outpoint], unsigned: true, aborted: true, unmined: true, posts: 0, available: amount
  }, 'original unavailable to spend before mining or draft leaked effects');
}

export async function runPaymentPickup(collect, { amount, pickup, receipt, ack }) {
  if (!Number.isSafeInteger(amount) || amount <= 0 ||
      !['unmined', 'no-pickup', 'intake-only'].includes(pickup) ||
      !['none', 'verified', 'reply-lost', 'undelivered'].includes(receipt) ||
      !['none', 'cleared', 'lost'].includes(ack) ||
      (pickup !== 'unmined' && (receipt !== 'none' || ack !== 'none')) ||
      (['reply-lost', 'undelivered'].includes(receipt) && ack !== 'none')) {
    throw Error('Declare the amount, pickup, receipt and acknowledgement before collection');
  }
  const plan = { amount, pickup, receipt, ack };
  const report = { schema: 'tpnil-payment-pickup@1', claim: 'LAB_SELF_TEST_ONLY', plan, outcome: 'PASS' };
  return observe(collect, report, inspect);
}

// Isolate recipient signatures from credit and conditional notice removal.
// Fix the capability before collection. An empty inbox cannot identify it.
export async function runReceiptPickup(collect, { amount, issuance }) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || !['unsupported', 'signed'].includes(issuance)) {
    throw Error('Declare the amount and receipt capability before collection');
  }
  const report = {
    schema: 'tpnil-receipt-pickup@1', claim: 'LAB_SELF_TEST_ONLY', plan: { amount, issuance }, outcome: 'PASS'
  };
  const result = await observe(collect, report, inspectReceipt);
  if (result.outcome === 'PASS') result.receipt = issuance === 'signed' ? 'VERIFIED' : 'UNSUPPORTED';
  return result;
}

function inspectReceipt({ amount, issuance }, trace) {
  const original = trace?.original;
  checkOriginal(original, amount);
  const signed = issuance === 'signed';
  const events = ['create', 'sign', 'deliver', 'credit'];
  // Both writes require credit. Some wallets issue a receipt after cleanup.
  if (!signed) events.push('ack');
  else if (trace.events?.[events.length] === 'ack') events.push('ack', 'receipt');
  else events.push('receipt', 'ack');
  events.push('recheck', 'restart');
  assert.deepEqual(trace.events, events, 'missing, repeated or out-of-order payment effect');
  const read = {
    verified: signed, state: signed ? 'received' : 'submitted', requiresPayment: false,
    requiresDelivery: false, credits: [original], remaining: 0
  };
  // The explicit check and fresh client must agree. Neither causes a write.
  assert.deepEqual(trace, { original, events, reads: [read, read] }, 'incorrect sender guidance, pickup or restart');
}

async function observe(collect, report, inspect) {
  const { plan } = report;
  let raw;
  try {
    raw = await collect({ ...plan });
  } catch (error) {
    if (!(error instanceof UnsupportedRoute)) throw error;
    return { ...report, outcome: 'BLOCKED', reason: error.message.split('\n')[0] };
  }
  let evidence;
  try {
    evidence = snapshot(raw);
  } catch {
    return { ...report, outcome: 'FAIL', reason: 'malformed or excessive observation' };
  }
  try {
    inspect(plan, evidence.trace);
  } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error;
    // Preserve a reference to failed evidence without returning unapproved fields.
    return { ...report, outcome: 'FAIL', reason: error.message.split('\n')[0], traceSha256: evidence.traceSha256 };
  }
  return { ...report, ...evidence };
}
