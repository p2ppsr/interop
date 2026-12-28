// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { hashJson } from '../src/json.mjs';
import { runPaymentRouting, UnsupportedRoute } from '../src/payment-routing.mjs';

// LAB_SELF_TEST_ONLY. Separate service queues, one retained token and an
// independent recipient ledger. Fault switches emulate known regressions.
function fixture({ amount, direction, variant, repetition, trace }, fault) {
  const queues = new Set();
  const token = hashJson({ amount, direction, variant, repetition });
  const outpoint = hashJson({ token }) + ':0';
  const entry = { amount, outpoint };
  const ledger = new Map();
  let opened = false;
  function store(route, body = token) {
    queues.add(route);
    trace.stored.push({ route, token: body, ...entry });
  }
  return {
    send() {
      const refused = ['missing', 'lookup-unavailable', 'conflicting', 'invalid-host'].includes(variant);
      if (refused && fault !== 'fallback') {
        if (fault === 'late-check') trace.created.push(outpoint);
        return 'refused';
      }
      trace.created.push(outpoint);
      trace.submitted.push(outpoint);
      store(refused || ['stale-route', 'alternate-inbox'].includes(variant) ? 'alternate' : 'receiver');
      if (fault === 'premature') ledger.set(outpoint, entry);
      if (variant === 'lost-reply') return 'pending';
      return fault === 'assume-credit' ? 'received' : 'relayed';
    },
    retry() {
      trace.duplicates.push({ ...trace.stored[0], token: fault === 'changed-retry' ? hashJson('other') : token });
      return 'relayed';
    },
    reopen() { opened = true; },
    receive(optIn) {
      if (!opened) throw Error('Receiver is offline');
      if (fault === 'unsolicited') trace.reads.push('alternate');
      const route = optIn ? 'alternate' : 'receiver';
      trace.reads.push(route);
      if (!queues.has(route)) return 0;
      if (!ledger.has(outpoint) || fault === 'double-credit') {
        trace.credited.push(entry);
        ledger.set(outpoint, entry);
      }
      if (variant === 'lost-ack' && !trace.lostAcks) trace.lostAcks++;
      else {
        queues.delete(route);
        trace.acknowledged.push(fault === 'wrong-ack' ? 'other' : route);
      }
      if (fault === 'early-ack') trace.earlyAck = true;
      return 1;
    },
    redeliver(link) {
      if (fault === 'unsupported') throw new UnsupportedRoute('link unavailable');
      if (link !== 'receiver-link') return fault === 'wrong-link' ? 'relayed' : 'refused';
      if (fault === 'replacement') trace.created.push(outpoint);
      if (fault === 'rebroadcast') trace.submitted.push(outpoint);
      store('receiver', fault === 'changed' ? hashJson('altered') : token);
      return 'relayed';
    },
    balance() { return fault === 'missing-credit' ? [] : [...ledger.values()]; },
    replayCopy() { queues.add('receiver'); },
    close() { queues.clear(); ledger.clear(); }
  };
}

test('the isolated routing rehearsal runs eleven exercises twice for each ordered pair', async () => {
  const result = await runPaymentRouting(params => fixture(params));
  assert.equal(result.claim, 'LAB_SELF_TEST_ONLY');
  assert.deepEqual(result.summary, { PASS: 44, FAIL: 0, BLOCKED: 0 });
  assert.equal(result.attemptsSha256, hashJson(result.attempts));
  assert.equal(new Set(result.attempts.map(t => [t.direction, t.variant, t.repetition].join('/'))).size, 44);
  assert.deepEqual(result, await runPaymentRouting(params => fixture(params)));
});

test('the observer catches false delivery, regenerated payments, lost credit and incorrect acknowledgements', async () => {
  for (const [variant, faults] of [
    ['missing', ['fallback', 'late-check']],
    ['receiver-link', ['assume-credit', 'premature', 'missing-credit', 'wrong-ack', 'early-ack']],
    ['alternate-inbox', ['unsolicited']],
    ['stale-route', ['wrong-link', 'replacement', 'rebroadcast', 'changed']],
    ['lost-reply', ['changed-retry']],
    ['lost-ack', ['double-credit']],
    ['duplicate-after-restart', ['double-credit']]
  ]) {
    for (const fault of faults) {
      const result = await runPaymentRouting(p => fixture(p, p.variant === variant ? fault : null));
      assert.deepEqual(result.summary, { PASS: 40, FAIL: 4, BLOCKED: 0 }, fault);
      assert.ok(result.attempts.filter(a => a.outcome === 'FAIL').every(a => a.variant === variant && a.reason));
    }
  }
});

test('unsupported recovery stays blocked and observer errors fail execution with cleanup', async () => {
  const result = await runPaymentRouting(p => fixture(p, 'unsupported'));
  assert.deepEqual(result.summary, { PASS: 40, FAIL: 0, BLOCKED: 4 });
  let closed = 0;
  await assert.rejects(runPaymentRouting(() => ({
    send() { throw Error('observer disconnected'); },
    close() { closed++; }
  })), /observer disconnected/);
  assert.equal(closed, 1);
});
