// SPDX-License-Identifier: Apache-2.0
// Optional ISI-4 source exercise. All identities, funds and transport are fixtures.
import { readFileSync } from 'node:fs';
import { digest, equal, hashJson, validate } from './json.mjs';

const schema = 'tpnil-reader-consent@0.1.0';
const oracleSha256 = digest(readFileSync(import.meta.filename));
const sha = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const properties = {
  walletSha256: sha, readerSha256: sha, adapterSha256: sha, environmentSha256: sha,
  receiptPermission: { enum: ['prompt', 'preauthorized'] }
};
const visit = ['review', 'allow-free', 'identity'];
const draft = [...visit, 'reserved', 'unsigned', 'spend-review'];
const purchase = [...draft, 'approve-spend', 'signed', 'saved', 'submitted'];

// An adapter reports what it saw at the prompt, wallet and transport boundaries.
// A terminal result is required even when no effect is expected.
function vectors({ receiptPermission }) {
  const lookup = receiptPermission === 'prompt' ? ['approve-receipt', 'history'] : ['history'];
  return [
    ['read-two-pages', 'readable', [...visit, 'signature', 'page', 'page']],
    ['identity-wrong-use', 'refused', []],
    ['reader-wrong-use', 'refused', []],
    ['clear-pending', 'canceled', ['review', 'cleared']],
    ['switch-during-reservation', 'profile-changed', ['reserved']],
    ['legacy-purchase', 'update-required', []],
    ['deny-payment', 'canceled', [...draft, 'deny-spend', 'aborted', 'canceled']],
    ['approve-once', 'submitted', purchase],
    ['recover-active', 'original', [...visit, ...lookup]],
    ['recover-restarted', 'original', lookup],
    ['ambiguous-receipt', 'unresolved', lookup],
    ['unrelated-receipt', 'unresolved', lookup],
    ...(receiptPermission === 'prompt' ? [['deny-lookup', 'refused', ['deny-receipt']]] : [])
  ];
}

function verdict([id, result, events], trace) {
  if (trace === null) return 'BLOCKED';
  validate({
    type: 'object', required: ['result', 'events'], properties: {
      result: { type: 'string', minLength: 1 },
      events: { type: 'array', items: { type: 'string', minLength: 1 } }
    }
  }, trace);
  const expected = { result, events };
  if (id.endsWith('-wrong-use')) {
    expected.request = { protocol: id.split('-')[0], operation: 'encrypt', counterparty: 'peer' };
  }
  if (events.includes('history') || id === 'deny-lookup') {
    expected.query = { labels: ['reader purchase A'], mode: 'all', limit: 2, includeLabels: true, seekPermission: true };
    const original = { intent: 'A', payment: 'original' };
    expected.checkpoint = { delivery: 'reply-lost', retained: 'intent-only', intent: 'A', restarted: id !== 'recover-active' };
    if (id === 'ambiguous-receipt') expected.candidates = [original, { intent: 'A', payment: 'second' }];
    if (id === 'unrelated-receipt') expected.candidates = [{ intent: 'B', payment: 'second' }];
    if (result === 'original') {
      expected.candidates = [original];
      expected.recovered = 'original';
    }
  }
  if (events.includes('spend-review')) {
    expected.quote = { price: 25, fee: 1, total: 26 };
    if (result === 'submitted') expected.submission = {
      prepared: 'original', saved: 'original', submitted: 'original', replacementRefused: true, repeatRefused: true
    };
  }
  return equal(trace, expected) ? 'PASS' : 'FAIL';
}

function freeze(pins) {
  validate({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false }, pins);
  return structuredClone(pins);
}

function report(pins, traces) {
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  const attempts = vectors(pins).map((vector, index) => {
    const trace = traces[index];
    const outcome = verdict(vector, trace);
    summary[outcome]++;
    return { id: vector[0], outcome, trace };
  });
  const data = { schema, claim: 'LAB_SELF_TEST_ONLY', oracleSha256, pins, attempts, summary };
  return { ...data, reportSha256: hashJson(data) };
}

export async function runReaderConsent(collect, pins) {
  const frozen = freeze(pins);
  const traces = [];
  for (const [id] of vectors(frozen)) {
    const trace = await collect(id);
    if (trace === undefined) throw Error('Missing reader observation for ' + id);
    traces.push(structuredClone(trace));
  }
  return report(frozen, traces);
}

// Recompute each disposition against independently supplied pins. A valid
// report can record failures and blocks. Its digest alone cannot verify it.
export function verifyReaderConsent(record, pins) {
  const expected = report(freeze(pins), record.attempts.map(attempt => attempt.trace));
  if (!equal(record, expected)) throw Error('Incomplete, altered or mismatched reader evidence');
  return expected.summary;
}
