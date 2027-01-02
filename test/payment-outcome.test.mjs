// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical, digest, hashJson, parseJson } from '../src/json.mjs';
import { runPaymentOutcome, verifyPaymentOutcome } from '../src/payment-outcome.mjs';

const pins = {
  walletSha256: digest('wallet'), applicationSha256: digest('application'),
  environmentSha256: digest('isolated'), adapterSha256: digest('collector'), boundary: 'provider'
};

// Independent synthetic collector. Bind a new intent before deriving or spending.
// A sign or delivery request can take effect even when the caller loses its reply.
function exercise(id, boundary = 'provider') {
  const [direction, fault] = id.split('/');
  const events = ['bind'];
  let input = fault;
  if (fault === 'derive-shortfall') {
    events.push('derive');
    input = 'shortfall';
  } else {
    events.push('propose');
    if (fault.startsWith('late-')) {
      events.push('sign');
      input = fault.slice(5);
    } else if (fault === 'delivery-timeout' || fault === 'delivered') {
      events.push('sign', 'deliver');
    }
  }
  if (fault.endsWith('-timeout')) input = 'timeout';

  let reply = input;
  if (input.startsWith('mixed-')) reply = boundary === 'provider' ? 'uncertain' : 'transaction-id';
  if (input === 'timeout') reply = 'no-reply';
  if (input === 'text-only') reply = 'text';
  if (input === 'delivered') reply = 'acknowledged';

  let guidance = 'uncertain';
  if (!events.includes('sign') && ['declined', 'shortfall'].includes(reply)) guidance = reply;
  if (reply === 'acknowledged') guidance = 'delivered';
  const checkpoint = guidance === 'uncertain' ? 'original-blocks-retry' : 'cleared';
  return { boundary, direction, stage: events.at(-1), input, events, reply, guidance, checkpoint };
}

for (const [boundary, count] of [['provider', 26], ['https', 8], ['json', 8], ['wire-json', 8]]) {
  test('collect and replay both directions through ' + boundary, async () => {
    const plan = { ...pins, boundary };
    const report = await runPaymentOutcome(id => exercise(id, boundary), plan);
    assert.equal(report.claim, 'LAB_SELF_TEST_ONLY');
    assert.equal(new Set(report.attempts.map(r => r.id)).size, count);
    const replay = parseJson(canonical(report));
    assert.deepEqual(verifyPaymentOutcome(replay, plan, report.reportSha256), { PASS: count, BLOCKED: 0, FAIL: 0 });
  });
}

test('catch erased evidence, confident declines after signing, retries and missing acknowledgments', async () => {
  const changes = {
    'send/mixed-decline': { guidance: 'declined', checkpoint: 'cleared' },
    'send/mixed-shortfall': { reply: 'shortfall' },
    'send/declined': { checkpoint: 'original-blocks-retry' },
    'send/derive-shortfall': { events: ['bind', 'derive', 'propose'] },
    'send/late-declined': { guidance: 'declined' },
    'return/late-shortfall': { guidance: 'shortfall' },
    'return/proposal-timeout': { events: ['bind', 'propose', 'propose'] },
    'return/delivery-timeout': { guidance: 'delivered', checkpoint: 'cleared' },
    'return/delivered': { events: ['bind', 'propose', 'sign', 'deliver', 'deliver'] },
    'return/text-only': { checkpoint: 'cleared' }
  };
  const report = await runPaymentOutcome(id => {
    if (id === 'return/declined') return null;
    return { ...exercise(id), ...changes[id] };
  }, pins);
  const failed = report.attempts.filter(a => a.outcome === 'FAIL').map(a => a.id);
  assert.deepEqual(failed.sort(), Object.keys(changes).sort());
  assert.deepEqual(verifyPaymentOutcome(report, pins, report.reportSha256), { PASS: 15, FAIL: 10, BLOCKED: 1 });
});

test('bind raw replies to their actual route and refusal type', async () => {
  const plan = { ...pins, boundary: 'wire-json' };
  const report = await runPaymentOutcome(id => {
    const row = exercise(id, plan.boundary);
    if (id === 'send/mixed-decline') row.reply = 'declined';
    if (id === 'return/mixed-shortfall') row.input = 'mixed-decline';
    if (id === 'return/shortfall') row.boundary = 'json';
    return row;
  }, plan);
  assert.deepEqual(verifyPaymentOutcome(report, plan, report.reportSha256), { PASS: 5, FAIL: 3, BLOCKED: 0 });
});

test('reject rehashed omissions, reordered trials, changed pins and relabeled blocks', async () => {
  const collected = await runPaymentOutcome(id => id === 'send/shortfall' ? null : exercise(id), pins);
  for (const change of [
    report => report.attempts.pop(),
    report => report.attempts.push(report.attempts[0]),
    report => report.attempts.reverse(),
    report => { report.pins.walletSha256 = digest('different'); },
    report => { report.attempts[1].outcome = 'PASS'; report.summary.PASS++; report.summary.BLOCKED--; },
    report => { report.claim = 'CONFORMANCE'; }
  ]) {
    const report = structuredClone(collected);
    change(report);
    delete report.reportSha256;
    report.reportSha256 = hashJson(report);
    assert.throws(() => verifyPaymentOutcome(report, pins, report.reportSha256));
  }
});

test('the fault stage is independent of later calls and the original digest anchors the result', async () => {
  const malformed = await runPaymentOutcome(id => {
    const row = exercise(id);
    if (id === 'send/late-mixed-decline') row.stage = 'propose';
    return row;
  }, pins);
  assert.deepEqual(verifyPaymentOutcome(malformed, pins, malformed.reportSha256), { PASS: 25, FAIL: 1, BLOCKED: 0 });
  const corrected = await runPaymentOutcome(exercise, pins);
  assert.throws(() => verifyPaymentOutcome(corrected, pins, malformed.reportSha256), /retained digest/);
  assert.throws(() => verifyPaymentOutcome(corrected, pins));
});

test('unknown plans and missing responses fail collection', async () => {
  await assert.rejects(runPaymentOutcome(exercise, { ...pins, boundary: 'invalid' }));
  await assert.rejects(runPaymentOutcome(exercise, { ...pins, walletSha256: 'invalid' }));
  await assert.rejects(runPaymentOutcome(() => {}, pins), /Missing observation/);
  await assert.rejects(runPaymentOutcome(() => ({ events: [] }), pins));
});
