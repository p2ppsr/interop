// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { hashJson } from '../src/json.mjs';
import { runPaymentReplay } from '../src/payment-replay.mjs';
import { UnsupportedRoute } from '../src/payment-routing.mjs';

const legacy = { relay: 'legacy', signedDirections: ['B-to-A'] };
const conditional = { ...legacy, relay: 'conditional' };

// LAB_SELF_TEST_ONLY. Observe the queue, receiver ledger and relay requests
// separately. A lost first ACK leaves the original on the service.
function fixture({ relay, signed, direction, variant, repetition, amount, conflict }) {
  const token = hashJson([direction, variant, repetition, amount, conflict]);
  const credit = { outpoint: hashJson(token) + ':0', amount, scope: hashJson(direction) };
  const id = hashJson([token, 'first']);
  const revision = name => relay === 'conditional' ? hashJson([token, name]) : null;
  const original = { host: 'receiver', id, revision: revision('first'), token, signed, credit };
  const trace = { original, credit, created: [credit.outpoint], submitted: [credit.outpoint], before: [] };
  const ledger = [];
  let queue = [original];
  function receive(restart) {
    const [notice] = queue;
    const events = [{ read: structuredClone(queue) }];
    const phase = { notice, events, actionable: false };
    if (!ledger.length) {
      events.push({ imported: credit });
      ledger.push(credit);
    }
    events.push({ credit: structuredClone(ledger) });
    if (notice.signed && !restart) {
      events.push({ receipt: { id, credit, verified: true, fee: 0 } });
    }
    if (restart && !notice.signed) {
      events.push({ read: structuredClone(queue) }, { credit: structuredClone(ledger) });
    }
    if (!restart || notice.signed || notice.revision) {
      const { host, id, revision } = notice;
      if (restart && conflict) {
        phase.replacement = { host, id, revision: hashJson('next'), token: hashJson('other') };
        queue = [phase.replacement];
      }
      const result = !restart && variant === 'lost-ack' ? 'lost' : queue[0].revision === revision ? 200 : 409;
      events.push({ ack: { host, id, revision, result } });
      if (result === 200) queue = [];
    }
    return { ...phase, balance: structuredClone(ledger), remaining: structuredClone(queue) };
  }
  trace.fresh = receive(false);
  if (variant === 'duplicate-after-restart') {
    queue = [{ ...original, id: hashJson('copy'), revision: revision('copy'), signed: false }];
  }
  trace.replay = receive(true);
  return trace;
}

test('legacy replays remain on the relay except for the original signed receipt retry', async () => {
  const result = await runPaymentReplay(fixture, legacy);
  assert.equal(result.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(result.schema, 'tpnil-routing-replay@2.0.0');
  assert.deepEqual(result.summary, { PASS: 8, FAIL: 0, BLOCKED: 0 });
  assert.equal(result.attemptsSha256, hashJson(result.attempts));
  for (const a of result.attempts) {
    const signedRetry = a.direction === 'B-to-A' && a.variant === 'lost-ack';
    assert.equal(a.disposition, signedRetry ? 'cleared' : 'retained');
  }
  const ordinary = await runPaymentReplay(fixture, { relay: 'legacy', signedDirections: [] });
  assert.ok(ordinary.attempts.every(a => a.disposition === 'retained'));
});

test('conditional cleanup clears exactly the matching row and preserves each racing replacement', async () => {
  const result = await runPaymentReplay(fixture, conditional);
  assert.deepEqual(result.summary, { PASS: 16, FAIL: 0, BLOCKED: 0 });
  assert.deepEqual(result, await runPaymentReplay(fixture, conditional));
  assert.equal(result.attempts.filter(a => a.disposition === 'replacement-preserved').length, 8);
  assert.equal(result.attempts.filter(a => a.disposition === 'cleared').length, 8);
});

test('a correct final balance cannot hide a bad credit, wrong proof or unsafe relay operation', async () => {
  for (const [label, mutate, select = () => true, options = conditional] of [
    ['new spend', t => t.created.push(hashJson('other'))],
    ['repeat submit', t => t.submitted.push(...t.submitted)],
    ['repeat import', t => t.replay.events.unshift({ imported: t.credit })],
    ['lost credit', t => t.replay.balance.pop()],
    ['missing inbox proof', t => { t.replay.events[0].read = []; }],
    ['wrong derivation', t => { t.replay.events[1].credit[0].scope = hashJson('other'); }],
    ['ambiguous credit', t => t.replay.events[1].credit.push(t.credit)],
    ['missing durable recheck', t => t.replay.events.splice(3, 1), p => !p.signed, legacy],
    ['cached original only', t => t.replay.events.splice(2, 1), p => !p.signed, legacy],
    ['import before read', t => t.fresh.events.unshift(t.fresh.events.splice(1, 1)[0])],
    ['unverified fresh notice', t => t.fresh.events.splice(0, 1)],
    ['visible first payment', t => { t.fresh.actionable = true; }],
    ['visible replay', t => { t.replay.actionable = true; }],
    ['bad signature', t => { t.fresh.events[3].receipt.verified = false; }, p => p.signed],
    ['receipt with a charge', t => { t.fresh.events[3].receipt.fee = 1; }, p => p.signed],
    ['signed ACK without read', t => t.replay.events.shift(), p => p.signed && p.variant === 'lost-ack', legacy],
    ['second receipt', t => t.replay.events.unshift(t.fresh.events[3]), p => p.signed],
    ['missing receipt ACK retry', t => t.replay.events.pop(), p => p.signed && p.variant === 'lost-ack', legacy],
    ['premature ACK', t => t.fresh.events.unshift(t.fresh.events.pop())],
    ['missing first ACK', t => t.fresh.events.pop()],
    ['wrong service', t => { t.replay.events.at(-1).ack.host = 'sender'; }],
    ['wrong message', t => { t.replay.events.at(-1).ack.id = hashJson('other'); }],
    ['wrong revision', t => { t.replay.events.at(-1).ack.revision = hashJson('other'); }],
    ['ID-only fallback', t => t.replay.events.push({ ack: { ...t.replay.events.at(-1).ack, revision: null } }), p => p.conflict],
    ['replacement removed', t => t.replay.remaining.pop(), p => p.conflict],
    ['wrong replacement ID', t => { t.replay.replacement.id = hashJson('wrong'); }, p => p.conflict],
    ['silent revision downgrade', t => { t.replay.events.at(-1).ack.revision = null; }],
    ['legacy replay removed', t => t.replay.remaining.pop(), p => !p.signed, legacy],
    ['legacy ID-only delete', t => t.replay.events.push(t.fresh.events.at(-1)), p => !p.signed, legacy]
  ]) {
    const result = await runPaymentReplay(p => {
      const trace = fixture(p);
      if (select(p)) mutate(trace);
      return trace;
    }, options);
    assert.ok(result.summary.FAIL > 0, label);
    for (const a of result.attempts) assert.equal(a.outcome, select(a) ? 'FAIL' : 'PASS', label);
  }
});

test('incomplete evidence fails only the affected attempt and retains the other observations', async () => {
  for (const missing of [
    'original', 'credit', 'fresh', 'replay', 'fresh.notice', 'replay.notice',
    'fresh.events', 'replay.events', 'fresh.actionable', 'replay.actionable'
  ]) {
    let first = true;
    const result = await runPaymentReplay(p => {
      const trace = fixture(p);
      if (first) {
        first = false;
        const [key, field] = missing.split('.');
        if (field) delete trace[key][field];
        else delete trace[key];
      }
      return trace;
    }, legacy);
    assert.deepEqual(result.summary, { PASS: 7, FAIL: 1, BLOCKED: 0 }, missing);
    assert.equal(result.attempts[0].outcome, 'FAIL', missing);
    assert.equal(result.attemptsSha256, hashJson(result.attempts));
  }
  const absent = await runPaymentReplay(() => undefined, legacy);
  assert.deepEqual(absent.summary, { PASS: 0, FAIL: 8, BLOCKED: 0 });
});

test('freeze capability choices, retain explicit blockers and propagate collection errors', async () => {
  const repeated = await runPaymentReplay(p => fixture({ ...p, repetition: 1 }), conditional);
  assert.deepEqual(repeated.summary, { PASS: 8, FAIL: 8, BLOCKED: 0 });
  assert.ok(repeated.attempts.filter(a => a.repetition === 2).every(a => a.reason === 'reused trial output'));
  await assert.rejects(runPaymentReplay(fixture, { ...legacy, relay: 'auto' }), /Declare/);
  await assert.rejects(runPaymentReplay(fixture, { ...legacy, signedDirections: ['unknown'] }), /Declare/);
  const result = await runPaymentReplay(p => {
    if (p.conflict) throw new UnsupportedRoute('no replacement injector');
    return fixture(p);
  }, conditional);
  assert.deepEqual(result.summary, { PASS: 8, FAIL: 0, BLOCKED: 8 });
  await assert.rejects(runPaymentReplay(() => { throw Error('collector offline'); }, legacy), /collector offline/);
});
