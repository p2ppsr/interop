// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { hashJson } from '../src/json.mjs';
import { runPaymentPickup } from '../src/payment-pickup.mjs';
import { UnsupportedRoute } from '../src/payment-routing.mjs';

// LAB_SELF_TEST_ONLY. A single payment in a fresh, empty recipient wallet.
const plan = { amount: 731, pickup: 'unmined', receipt: 'verified', ack: 'lost' };
const point = 'ab'.repeat(32) + ':1';
const payment = { outpoint: point, amount: 731, scope: hashJson('isolated payment') };
const empty = { credits: [], available: 0 };

function fixture() {
  const state = { credits: [payment], spendable: [point], available: 731, unmined: true };
  const read = { authenticated: true, notices: [payment] };
  return structuredClone({
    original: payment, reviewedDebit: 740, debits: [740], created: [point], submitted: [point],
    stored: [payment], before: empty, read, imports: [payment],
    network: { outpoint: point, status: 'SEEN_ON_NETWORK' },
    fresh: state, receipts: [{ payment, afterCredit: true, fee: 0, reply: 'confirmed' }],
    verified: [payment], sender: 'received', acks: [{ payment, afterCredit: true, result: 'lost' }],
    remaining: [payment],
    restart: { ...state, reopened: true, read, actionable: false, imports: 0, receiptWrites: 0, acknowledgements: 0 },
    probe: { inputs: [point], unsigned: true, aborted: true, unmined: true, posts: 0, available: 731 }
  });
}

test('verified receipt survives a lost acknowledgement and passive restart', async () => {
  const result = await runPaymentPickup(fixture, plan);
  assert.equal(result.outcome, 'PASS');
  assert.equal(result.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(result.traceSha256, hashJson(fixture()));
  for (const status of ['ACCEPTED_BY_NETWORK', 'SEEN_MULTIPLE_NODES']) {
    const unmined = { ...fixture(), acks: [], network: { outpoint: point, status } };
    const retained = await runPaymentPickup(() => unmined, { ...plan, ack: 'none' });
    assert.equal(retained.outcome, 'PASS');
  }
});

test('only a verified signature supports Received, even when pickup or cleanup succeeded', async () => {
  const cleared = fixture();
  cleared.acks[0].result = 'cleared';
  cleared.remaining = [];
  cleared.restart.read = { authenticated: true, notices: [] };
  cleared.receipts = [];
  cleared.verified = [];
  cleared.sender = 'submitted';
  const ordinary = { ...plan, receipt: 'none', ack: 'cleared' };
  assert.equal((await runPaymentPickup(() => cleared, ordinary)).outcome, 'PASS');
  cleared.sender = 'received';
  assert.equal((await runPaymentPickup(() => cleared, ordinary)).outcome, 'FAIL');

  const uncertain = fixture();
  uncertain.receipts[0].reply = 'unknown';
  uncertain.acks = [];
  const lost = { ...plan, receipt: 'reply-lost', ack: 'none' };
  assert.equal((await runPaymentPickup(() => uncertain, lost)).outcome, 'PASS');
  uncertain.verified = [];
  uncertain.sender = 'submitted';
  assert.equal((await runPaymentPickup(() => uncertain, lost)).outcome, 'FAIL');
  assert.equal((await runPaymentPickup(() => uncertain, { ...lost, receipt: 'undelivered' })).outcome, 'PASS');
});

test('empty authenticated inbox and intake without acceptance are separate negative controls', async () => {
  for (const pickup of ['no-pickup', 'intake-only']) {
    const negative = { ...plan, pickup, receipt: 'none', ack: 'none' };
    const trace = { ...fixture(), sender: 'submitted', receipts: [], verified: [], acks: [],
      fresh: empty, restart: null, probe: null };
    if (pickup === 'no-pickup') {
      trace.read.notices = [];
      trace.network = null;
      trace.imports = [];
      trace.remaining = [];
    } else trace.network.status = 'RECEIVED';
    assert.equal((await runPaymentPickup(() => trace, negative)).outcome, 'PASS');
    assert.equal((await runPaymentPickup(() => trace, plan)).outcome, 'FAIL');
    trace.fresh = fixture().fresh;
    assert.equal((await runPaymentPickup(() => trace, negative)).outcome, 'FAIL');
  }
});

test('reject incomplete evidence, unrelated outputs, extra debits and premature claims', async () => {
  const wrong = { ...payment, scope: hashJson('other recipient') };
  for (const change of [
    t => { t.original.outpoint = 4; }, t => { t.original.scope = ''; },
    t => { t.read.authenticated = false; }, t => { t.read.notices = [wrong]; },
    t => t.debits.push(740), t => t.created.push(point), t => t.submitted.push(point),
    t => t.imports.push(payment), t => { t.network.status = 'RECEIVED'; },
    t => { t.network.status = 'MINED'; }, t => { t.network.outpoint = point + '0'; },
    t => { t.fresh.available--; }, t => { t.fresh.spendable = []; },
    t => { t.fresh.unmined = false; }, t => { t.restart.unmined = false; },
    t => { t.restart.credits = [wrong]; }, t => { t.restart.imports++; },
    t => { t.restart.receiptWrites++; }, t => { t.restart.acknowledgements++; },
    t => { delete t.restart.actionable; }, t => { t.restart.reopened = false; },
    t => { t.receipts[0].afterCredit = false; }, t => { t.receipts[0].fee++; },
    t => { t.acks[0].afterCredit = false; }, t => { t.verified = [wrong]; },
    t => { t.probe.inputs = [point + '0']; }, t => { t.probe.posts++; },
    t => { t.probe.aborted = false; }, t => { t.probe.unsigned = false; },
    t => { t.probe.unmined = false; }, t => { t.probe.available = 0; }
  ]) {
    const trace = fixture();
    change(trace);
    const result = await runPaymentPickup(() => trace, plan);
    assert.equal(result.outcome, 'FAIL', String(change));
    assert.equal(result.traceSha256, hashJson(trace));
  }
  for (const raw of [undefined, null, 0, [], 'unrelated-marker', {}]) {
    const bad = await runPaymentPickup(() => raw, plan);
    assert.equal(bad.outcome, 'FAIL');
    assert.equal('trace' in bad, false);
    assert.ok(!JSON.stringify(bad).includes('unrelated-marker'));
  }
  for (const key of Object.keys(fixture())) {
    const trace = fixture();
    delete trace[key];
    const result = await runPaymentPickup(() => trace, plan);
    assert.equal(result.outcome, 'FAIL', key);
    assert.equal('trace' in result, false);
  }
});

test('require a fixed plan and distinguish unavailable capability from collector errors', async () => {
  for (const override of [{ pickup: 'auto' }, { amount: 0 }, { receipt: 'reply-lost' }, { ack: 'auto' },
    { pickup: 'intake-only' }, { pickup: 'no-pickup' }]) {
    await assert.rejects(runPaymentPickup(fixture, { ...plan, ...override }), /Declare/);
  }
  const blocked = await runPaymentPickup(() => { throw new UnsupportedRoute('No unsigned drafts'); }, plan);
  assert.equal(blocked.outcome, 'BLOCKED');
  assert.equal(blocked.reason, 'No unsigned drafts');
  await assert.rejects(runPaymentPickup(() => { throw Error('reader crashed'); }, plan), /reader crashed/);
});

test('fail closed without exposing unexpected fields or hashing invalid data', async () => {
  let getterCalled = false;
  for (const change of [
    t => { t.debug = 'unrelated-marker'; },
    t => { t.probe.note = 'unrelated-marker'; },
    t => { t[Symbol('unrelated-marker')] = true; },
    t => { t.acks = Array(2); },
    t => { t.probe.posts = undefined; },
    t => { t.receipts = [1n]; },
    t => { t.restart.available = NaN; },
    t => { t.network.status = '\ud800'; },
    t => { t.imports.push(t); },
    t => { t.verified = new Map(); },
    t => { t.restart.read.notices = Array(1e6); },
    t => { Object.defineProperty(t, 'debug', { get() { getterCalled = true; } }); }
  ]) {
    const trace = fixture();
    change(trace);
    const result = await runPaymentPickup(() => trace, plan);
    assert.equal(result.outcome, 'FAIL', String(change));
    assert.equal('trace' in result, false);
    assert.ok(!JSON.stringify(result).includes('unrelated-marker'));
  }
  assert.equal(getterCalled, false);
});
