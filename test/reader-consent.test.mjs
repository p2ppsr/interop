// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical, digest, hashJson, parseJson } from '../src/json.mjs';
import { runReaderConsent, verifyReaderConsent } from '../src/reader-consent.mjs';

const plan = {
  walletSha256: digest('wallet-fixture'), readerSha256: digest('reader-fixture'),
  adapterSha256: digest('adapter-fixture'), environmentSha256: digest('controlled'),
  receiptPermission: 'prompt'
};

function sample(id, permission = 'prompt') {
  const events = [];
  const trace = { events };
  function visit() { events.push('review', 'allow-free', 'identity'); }
  function finish(result) { return { ...trace, result }; }

  switch (id) {
    case 'read-two-pages':
      visit();
      events.push('signature', 'page', 'page');
      return finish('readable');
    case 'identity-wrong-use':
    case 'reader-wrong-use':
      trace.request = { protocol: id === 'identity-wrong-use' ? 'identity' : 'reader', operation: 'encrypt', counterparty: 'peer' };
      return finish('refused');
    case 'clear-pending':
      events.push('review', 'cleared');
      return finish('canceled');
    case 'switch-during-reservation':
      events.push('reserved');
      return finish('profile-changed');
    case 'legacy-purchase':
      return finish('update-required');
    case 'deny-payment':
    case 'approve-once':
      visit();
      events.push('reserved', 'unsigned', 'spend-review');
      trace.quote = { price: 25, fee: 1, total: 26 };
      if (id === 'deny-payment') {
        events.push('deny-spend', 'aborted', 'canceled');
        return finish('canceled');
      }
      events.push('approve-spend', 'signed', 'saved', 'submitted');
      trace.submission = {
        prepared: 'original', saved: 'original', submitted: 'original',
        replacementRefused: true, repeatRefused: true
      };
      return finish('submitted');
    case 'recover-active':
    case 'recover-restarted':
    case 'ambiguous-receipt':
    case 'unrelated-receipt':
    case 'deny-lookup':
      if (id === 'recover-active') visit();
      trace.checkpoint = { delivery: 'reply-lost', retained: 'intent-only', intent: 'A', restarted: id !== 'recover-active' };
      trace.query = { labels: ['reader purchase A'], mode: 'all', includeLabels: true, limit: 2, seekPermission: true };
      if (id === 'deny-lookup') {
        events.push('deny-receipt');
        return finish('refused');
      }
      if (permission === 'prompt') events.push('approve-receipt');
      events.push('history');
      trace.candidates = [{ intent: 'A', payment: 'original' }];
      if (id === 'ambiguous-receipt') {
        trace.candidates.push({ intent: 'A', payment: 'second' });
        return finish('unresolved');
      }
      if (id === 'unrelated-receipt') {
        trace.candidates = [{ intent: 'B', payment: 'second' }];
        return finish('unresolved');
      }
      trace.recovered = 'original';
      return finish('original');
    default: throw Error('Unexpected reader vector ' + id);
  }
}

test('separate label policies retain their own scope and deterministic replay', async () => {
  for (const receiptPermission of ['prompt', 'preauthorized']) {
    const pins = { ...plan, receiptPermission };
    const run = () => runReaderConsent(id => sample(id, receiptPermission), pins);
    const record = await run();
    assert.deepEqual(record, await run());
    assert.deepEqual(verifyReaderConsent(parseJson(canonical(record)), pins),
      { PASS: receiptPermission === 'prompt' ? 13 : 12, FAIL: 0, BLOCKED: 0 });
  }
});

test('unsafe or incomplete outcomes stay visible in valid reports', async () => {
  for (const [target, change] of [
    ['identity-wrong-use', t => t.events.push('raw-encrypt')],
    ['reader-wrong-use', t => t.events.push('allow-free')],
    ['clear-pending', t => { t.result = 'pending'; }],
    ['switch-during-reservation', t => t.events.push('unsigned')],
    ['legacy-purchase', t => { t.result = 'generic-failure'; }],
    ['read-two-pages', t => t.events.push('review')],
    ['read-two-pages', t => t.events.splice(1, 0, 'signed')],
    ['deny-payment', t => t.events.splice(-2, 1)],
    ['approve-once', t => t.events.push('submitted')],
    ['approve-once', t => t.events.splice(5, 1)],
    ['approve-once', t => { t.quote.total = 25; }],
    ['approve-once', t => { t.submission.submitted = 'other'; }],
    ['approve-once', t => { t.submission.repeatRefused = false; }],
    ['approve-once', t => { t.submission.replacementRefused = false; }],
    ['recover-active', t => { t.query.seekPermission = false; }],
    ['recover-restarted', t => t.query.labels.push('other')],
    ['recover-restarted', t => { t.query.limit = 1; }],
    ['recover-restarted', t => { t.recovered = 'other'; }],
    ['deny-lookup', t => t.events.push('history')],
    ['unrelated-receipt', t => { t.result = 'original'; }],
    ['ambiguous-receipt', t => t.events.push('signed')],
    ['ambiguous-receipt', t => t.candidates.pop()],
    ['unrelated-receipt', t => { delete t.candidates; }],
    ['recover-active', t => { t.checkpoint.retained = 'header'; }],
    ['recover-restarted', t => { t.checkpoint.restarted = false; }],
    ['recover-restarted', t => { t.checkpoint.delivery = 'success'; }],
    ['identity-wrong-use', t => { t.request.protocol = 'reader'; }]
  ]) {
    const record = await runReaderConsent(id => {
      const trace = sample(id);
      if (target === id) change(trace);
      return trace;
    }, plan);
    assert.deepEqual(verifyReaderConsent(record, plan), { PASS: 12, FAIL: 1, BLOCKED: 0 });
    assert.equal(record.attempts.find(a => a.id === target).outcome, 'FAIL');
  }
});

test('explicit absence stays blocked and missing observations fail collection', async () => {
  const record = await runReaderConsent(id => id === 'approve-once' ? null : sample(id), plan);
  assert.deepEqual(verifyReaderConsent(record, plan), { PASS: 12, FAIL: 0, BLOCKED: 1 });
  await assert.rejects(runReaderConsent(() => undefined, plan), /Missing reader/);
  for (const missing of [{}, { events: [] }, { result: 'refused' }, { result: '', events: [] }]) {
    await assert.rejects(runReaderConsent(() => missing, plan));
    const incomplete = structuredClone(record);
    incomplete.attempts[0].trace = missing;
    assert.throws(() => verifyReaderConsent(incomplete, plan), /missing|string too short/);
  }
  await assert.rejects(runReaderConsent(sample, { ...plan, receiptPermission: 'guess' }), /enum/);
  await assert.rejects(runReaderConsent(sample, { ...plan, walletSha256: 'latest' }), /pattern/);
});

test('replay recomputes outcomes with independent pins even after rehashing', async () => {
  const original = await runReaderConsent(sample, plan);
  for (const change of [
    r => r.attempts.pop(),
    r => r.attempts.push(r.attempts[0]),
    r => { r.attempts[0] = r.attempts[1]; },
    r => { r.attempts[1].trace.events.push('raw-encrypt'); },
    r => { r.attempts[0].outcome = 'BLOCKED'; },
    r => { r.summary.FAIL++; },
    r => { r.pins.adapterSha256 = digest('different'); },
    r => { r.pins.receiptPermission = 'preauthorized'; },
    r => { r.oracleSha256 = digest('other oracle'); },
    r => { r.claim = 'SUT'; }
  ]) {
    const { reportSha256, ...data } = structuredClone(original);
    change(data);
    assert.throws(() => verifyReaderConsent({ ...data, reportSha256: hashJson(data) }, plan));
  }
});
