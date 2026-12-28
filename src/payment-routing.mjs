// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { hashJson } from './json.mjs';

// Synthetic source-level exercise of proposed ISI-4 PAY-01/02/03/04/07.
// No application success message is an oracle for a debit or credit.
const refused = ['missing', 'lookup-unavailable', 'conflicting', 'invalid-host'];
const vectors = [
  ...refused, 'advertised', 'receiver-link', 'lost-reply', 'lost-ack',
  'duplicate-after-restart', 'stale-route', 'alternate-inbox'
];
const directions = ['A-to-B', 'B-to-A'];
const amount = 731;

export class UnsupportedRoute extends Error {}

async function exercise(pair, variant, trace) {
  const readBalance = async () => {
    const rows = structuredClone(await pair.balance());
    trace.balances.push(rows);
    return rows;
  };
  const stale = variant === 'stale-route' || variant === 'alternate-inbox';
  const outcome = await pair.send();
  if (refused.includes(variant)) {
    assert.equal(outcome, 'refused', 'unresolved route was accepted');
    for (const key of ['created', 'submitted', 'stored', 'credited', 'acknowledged']) {
      assert.equal(trace[key].length, 0, `unresolved destination: ${key}`);
    }
    assert.deepEqual(await readBalance(), [], 'credit on a refused payment');
    return;
  }
  assert.equal(trace.stored.length, 1, 'expected one relay write');
  const original = structuredClone(trace.stored[0]);
  if (variant === 'lost-reply') {
    assert.equal(outcome, 'pending', 'lost reply requires a recoverable payment');
    assert.equal(trace.duplicates.length, 0, 'unexpected automatic retry');
    assert.equal(await pair.retry(), 'relayed', 'retry of stored payment did not recover');
    assert.deepEqual(trace.duplicates, [original], 'relay did not reject the exact duplicate');
  } else {
    assert.equal(outcome, 'relayed', 'sender must report relay handoff without inferring receipt');
  }
  assert.equal(original.route, stale ? 'alternate' : 'receiver', 'wrong destination');
  assert.equal(original.amount, amount, 'wrong amount');
  assert.match(original.token, /^[a-f0-9]{64}$/, 'missing remittance digest');
  assert.match(original.outpoint, /^[a-f0-9]{64}:[0-9]+$/, 'missing payment output');
  const singleSpend = () => {
    assert.deepEqual(trace.created, [original.outpoint], 'replacement payment created');
    assert.deepEqual(trace.submitted, [original.outpoint], 'original submitted more than once or not submitted');
  };
  singleSpend();
  assert.equal(trace.credited.length, 0, 'credited before inbox read');
  assert.deepEqual(await readBalance(), [], 'relay handoff alone changed recipient balance');
  await pair.reopen();
  if (stale) {
    assert.equal(await pair.receive(false), 0, 'inbox claimed a missing payment');
    assert.deepEqual([...new Set(trace.reads)], ['receiver'], 'unexpected relay access before opt-in');
    assert.equal(trace.credited.length, 0, 'credit without original');
    if (variant === 'stale-route') {
      for (const wrong of ['other-identity', 'other-amount']) {
        assert.equal(await pair.redeliver(wrong), 'refused', 'mismatched recovery request accepted');
        assert.equal(trace.stored.length, 1, 'mismatched recovery request disclosed a token');
      }
      assert.equal(await pair.redeliver('receiver-link'), 'relayed', 'original not shared');
      assert.deepEqual(trace.stored, [original, { ...original, route: 'receiver' }], 'redelivery changed the original');
    }
  }
  const optIn = variant === 'alternate-inbox';
  assert.equal(await pair.receive(optIn), 1, 'recipient did not see exactly one payment');
  const host = optIn ? 'alternate' : 'receiver';
  assert.ok(trace.reads.includes(host), 'missing expected inbox read');
  assert.ok(trace.reads.every(route => route === 'receiver' || (optIn && route === 'alternate')), 'unrequested service access');
  const credit = { outpoint: original.outpoint, amount };
  assert.deepEqual(trace.credited, [credit], 'incorrect initial credit');
  assert.deepEqual(await readBalance(), [credit], 'recipient ledger disagrees with payment');
  if (variant === 'lost-ack') {
    assert.equal(trace.lostAcks, 1, 'acknowledgement fault was not exercised');
    assert.equal(trace.acknowledged.length, 0, 'unexpected acknowledgment');
  }
  const reads = trace.reads.length;
  await pair.reopen();
  const duplicate = variant === 'duplicate-after-restart';
  if (duplicate) await pair.replayCopy();
  await pair.receive(false);
  assert.deepEqual([...new Set(trace.reads.slice(reads))], ['receiver'], 'unexpected inbox after restart');
  assert.deepEqual(await readBalance(), [credit], 'persistent credit lost or changed');
  assert.deepEqual(trace.credited, [credit], 'reopen or late copy caused a second credit attempt');
  const acknowledgements = duplicate ? ['receiver', 'receiver'] : [host];
  assert.deepEqual(trace.acknowledged, acknowledgements, 'acknowledgement missing or on wrong host');
  assert.equal(trace.earlyAck, false, 'acknowledgement preceded durable credit');
  assert.deepEqual(trace.stored[0], original, 'original receipt overwritten');
  assert.equal(trace.stored.length, variant === 'stale-route' ? 2 : 1, 'unexpected relay write');
  assert.equal(trace.duplicates.length, variant === 'lost-reply' ? 1 : 0, 'unexpected duplicate submission');
  singleSpend();
}

// The caller supplies an isolated collector for each attempt. Unexpected
// collector exceptions invalidate execution. Only an explicit missing
// capability is BLOCKED. A failed assertion is retained as evidence.
export async function runPaymentRouting(createPair) {
  const attempts = [];
  for (const direction of directions) for (const variant of vectors) for (const repetition of [1, 2]) {
    const id = { direction, variant, repetition };
    const trace = {
      created: [], submitted: [], stored: [], duplicates: [], reads: [], credited: [], balances: [],
      acknowledged: [], lostAcks: 0, earlyAck: false
    };
    let pair;
    let outcome = 'PASS', reason;
    try {
      pair = await createPair({ ...id, amount, trace });
      await exercise(pair, variant, trace);
    } catch (error) {
      if (error instanceof UnsupportedRoute) outcome = 'BLOCKED';
      else if (error instanceof assert.AssertionError) outcome = 'FAIL';
      else throw error;
      reason = error.message.split('\n')[0];
    } finally {
      if (pair) await pair.close();
    }
    attempts.push({ ...id, outcome, ...(reason ? { reason } : {}), trace: structuredClone(trace) });
  }
  const summary = Object.fromEntries(['PASS', 'FAIL', 'BLOCKED'].map(k => [k, attempts.filter(a => a.outcome === k).length]));
  return { schema: 'tpnil-routing-self-test@1', claim: 'LAB_SELF_TEST_ONLY', summary, attempts, attemptsSha256: hashJson(attempts) };
}
