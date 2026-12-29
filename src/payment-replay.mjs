// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { hashJson } from './json.mjs';
import { UnsupportedRoute } from './payment-routing.mjs';

// Optional PAY-04 source rehearsal. Keep the v1 routing oracle frozen.
const directions = ['A-to-B', 'B-to-A'];
const variants = ['lost-ack', 'duplicate-after-restart'];
const sha256 = /^[a-f0-9]{64}$/;
const amount = 731;

function check({ relay, signed, variant, conflict }, trace) {
  assert.ok(trace?.original && trace.credit && trace.fresh && trace.replay, 'incomplete payment trace');
  const { original, credit, fresh, replay } = trace;
  assert.ok(replay.notice, 'missing replay notice');
  const conditional = relay === 'conditional';
  const copy = variant === 'duplicate-after-restart';
  const receiptRetry = signed && !copy;
  assert.match(credit.outpoint, /^[a-f0-9]{64}:(0|[1-9][0-9]*)$/, 'invalid output');
  assert.equal(credit.amount, amount, 'wrong value');
  // Scope binds the network, recipient, authenticated sender and derivation.
  assert.match(credit.scope, sha256, 'missing payment scope');
  assert.match(original.token, sha256, 'missing token digest');
  assert.match(original.id, sha256, 'missing message identifier digest');
  assert.equal(original.host, 'receiver', 'wrong delivery service');
  assert.equal(original.signed, signed, 'receipt policy changed');
  assert.deepEqual(original.credit, credit, 'relay payload differs from original');
  assert.deepEqual(trace.created, [credit.outpoint], 'unexpected payment creation');
  assert.deepEqual(trace.submitted, [credit.outpoint], 'unexpected submission');
  assert.deepEqual(trace.before, [], 'credit preceded delivery');
  assert.deepEqual(fresh.notice, original, 'wrong initial delivery');
  const notice = replay.notice;
  if (copy) {
    assert.match(notice.id, sha256, 'missing copy identifier');
    assert.notEqual(notice.id, original.id, 'copy reused the original ID');
    if (conditional) assert.notEqual(notice.revision, original.revision, 'copy reused the original revision');
    assert.deepEqual(notice, { ...original, id: notice.id, revision: notice.revision, signed: false },
      'late copy changed the original payment');
  } else {
    assert.deepEqual(notice, original, 'lost acknowledgement did not retain the original');
  }

  checkPhase(fresh, credit, { initial: true, conditional, signed, copy });
  checkPhase(replay, credit, { initial: false, conditional, receiptRetry, conflict });
  assert.deepEqual(fresh.remaining, copy ? [] : [original], 'first acknowledgement had the wrong effect');
  if (conflict) {
    const other = replay.replacement;
    assert.ok(other, 'missing replacement');
    assert.match(other.revision, sha256, 'missing replacement revision');
    assert.notEqual(other.revision, notice.revision, 'no revision change');
    assert.match(other.token, sha256, 'missing replacement token digest');
    assert.notEqual(other.token, original.token, 'no competing notice');
    assert.equal(other.id, notice.id, 'replacement used a different ID');
    assert.equal(other.host, notice.host, 'replacement used a different host');
    assert.deepEqual(replay.remaining, [other], 'replacement changed or deleted');
    return 'replacement-preserved';
  }
  assert.equal(replay.replacement, undefined, 'unexpected replacement');
  const retained = !conditional && !receiptRetry;
  assert.deepEqual(replay.remaining, retained ? [notice] : [], 'wrong relay state after restart');
  return retained ? 'retained' : 'cleared';
}

function checkPhase(phase, credit, { initial, conditional, signed, copy, receiptRetry, conflict }) {
  const { notice, events } = phase;
  assert.ok(Array.isArray(events), 'missing event list');
  const { host, id, revision } = notice;
  if (conditional) assert.match(revision, sha256, 'missing relay revision');
  else assert.equal(revision, null, 'unexpected legacy revision');
  const ordinaryReplay = !initial && !receiptRetry;
  const writes = [];
  if (initial && signed) writes.push({ receipt: { id, credit, verified: true, fee: 0 } });
  if (conditional || !ordinaryReplay) {
    const result = initial ? (copy ? 200 : 'lost') : (conflict ? 409 : 200);
    writes.push({ ack: { host, id, revision, result } });
  }

  // Verify the event order as well as the final balance. Ordinary replays
  // require a new authenticated lookup between two durable credit reads.
  let listed = false, imported = false, verified = false, refreshed = false, rechecked = false;
  const observed = [];
  for (const event of events) {
    assert.ok(event && typeof event === 'object', 'missing event');
    if (Object.hasOwn(event, 'read')) {
      assert.deepEqual(event, { read: [notice] }, 'wrong authenticated notice');
      listed = true;
      if (verified) refreshed = true;
    } else if (Object.hasOwn(event, 'imported')) {
      assert.ok(listed && initial && !imported, 'unexpected import attempt');
      assert.deepEqual(event, { imported: credit }, 'wrong import');
      imported = true;
    } else if (Object.hasOwn(event, 'credit')) {
      assert.ok(listed && (!initial || imported), 'credit preceded delivery');
      assert.deepEqual(event, { credit: [credit] }, 'incorrect durable credit');
      verified = true;
      if (refreshed) rechecked = true;
    } else {
      assert.ok(verified && (!ordinaryReplay || rechecked), 'write preceded verification');
      observed.push(event);
    }
  }
  assert.ok(verified && (!ordinaryReplay || rechecked), 'missing durable credit verification');
  assert.deepEqual(observed, writes, 'unexpected receipt or acknowledgement');
  assert.deepEqual(phase.balance, [credit], 'ledger lost or duplicated the credit');
  assert.equal(phase.actionable, false, 'missing proof that the credited original is no longer actionable');
}

export async function runPaymentReplay(collect, { relay, signedDirections }) {
  if (!['legacy', 'conditional'].includes(relay) || !Array.isArray(signedDirections) ||
      new Set(signedDirections).size !== signedDirections.length ||
      !signedDirections.every(d => directions.includes(d))) {
    throw Error('Declare the relay and signed receipt directions before collection');
  }
  const plan = directions.map(direction => ({ direction, relay, signed: signedDirections.includes(direction) }));
  const attempts = [];
  const outputs = new Set();
  for (const profile of plan) for (const variant of variants) {
    for (const conflict of relay === 'conditional' ? [false, true] : [false]) for (const repetition of [1, 2]) {
      const id = { ...profile, variant, conflict, repetition, amount };
      const attempt = { ...id, outcome: 'PASS' };
      try {
        attempt.trace = structuredClone(await collect({ ...id }) ?? null);
        const disposition = check(id, attempt.trace);
        const output = attempt.trace.credit.outpoint;
        assert.ok(!outputs.has(output), 'reused trial output');
        outputs.add(output);
        attempt.disposition = disposition;
      } catch (error) {
        if (error instanceof UnsupportedRoute) attempt.outcome = 'BLOCKED';
        else if (error instanceof assert.AssertionError) attempt.outcome = 'FAIL';
        else throw error;
        attempt.reason = error.message.split('\n')[0];
      }
      attempts.push(attempt);
    }
  }
  const summary = Object.fromEntries(['PASS', 'FAIL', 'BLOCKED'].map(k => [k, attempts.filter(a => a.outcome === k).length]));
  return { schema: 'tpnil-routing-replay@2.0.0', claim: 'LAB_SELF_TEST_ONLY', summary, attempts, attemptsSha256: hashJson(attempts) };
}
