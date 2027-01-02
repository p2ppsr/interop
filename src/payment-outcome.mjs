// SPDX-License-Identifier: Apache-2.0
// Optional ISI-4 exercise for synthetic payment replies and interrupted delivery.
import { readFileSync } from 'node:fs';
import { digest, equal, hashJson, validate } from './json.mjs';

const oracleSha256 = digest(readFileSync(import.meta.filename));
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const properties = {
  walletSha256: hash, applicationSha256: hash, adapterSha256: hash, environmentSha256: hash,
  boundary: { enum: ['provider', 'https', 'json', 'wire-json'] }
};
const draft = ['bind', 'propose'];
const signing = [...draft, 'sign'];
const delivery = [...signing, 'deliver'];

// Each input is injected at one boundary. The provider must preserve ambiguity
// before SDK conversion. The HTTP client must catch a contradictory raw reply.
function cases(boundary) {
  const provider = boundary === 'provider';
  const mixed = (fault, events) => [fault, events, provider ? 'uncertain' : 'transaction-id', 'uncertain'];
  const common = [
    ['declined', draft, 'declined', 'declined'],
    ['shortfall', draft, 'shortfall', 'shortfall'],
    mixed('mixed-decline', draft),
    mixed('mixed-shortfall', draft)
  ];
  if (!provider) return common;
  return [...common,
    ['derive-shortfall', ['bind', 'derive'], 'shortfall', 'shortfall'],
    ['text-only', draft, 'text', 'uncertain'],
    ['proposal-timeout', draft, 'no-reply', 'uncertain'],
    ['late-declined', signing, 'declined', 'uncertain'],
    ['late-shortfall', signing, 'shortfall', 'uncertain'],
    mixed('late-mixed-decline', signing),
    mixed('late-mixed-shortfall', signing),
    ['delivery-timeout', delivery, 'no-reply', 'uncertain'],
    ['delivered', delivery, 'acknowledged', 'delivered']
  ];
}

function plan(pins) {
  validate({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false }, pins);
  return ['send', 'return'].flatMap(direction => cases(pins.boundary).map(([id, events, reply, guidance]) => ({
    id: direction + '/' + id, expected: {
      boundary: pins.boundary, direction, stage: events.at(-1), input: id.replace(/^(?:derive|late|proposal|delivery)-/, ''), events, reply, guidance,
      checkpoint: guidance === 'uncertain' ? 'original-blocks-retry' : 'cleared'
    }
  })));
}

function verdict(expected, trace) {
  if (trace === null) return 'BLOCKED';
  const label = { type: 'string', minLength: 1 };
  validate({
    type: 'object', required: Object.keys(expected), properties: {
      boundary: label, direction: label, stage: label, input: label, events: { type: 'array', items: label },
      reply: label, guidance: label, checkpoint: label
    }
  }, trace);
  return equal(trace, expected) ? 'PASS' : 'FAIL';
}

function report(pins, observations) {
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  const attempts = plan(pins).map(({ id, expected }, index) => {
    const trace = observations[index];
    const outcome = verdict(expected, trace);
    summary[outcome]++;
    return { id, trace, outcome };
  });
  const data = { schema: 'tpnil-payment-outcome@0.1.0', claim: 'LAB_SELF_TEST_ONLY', oracleSha256, pins, attempts, summary };
  return { ...data, reportSha256: hashJson(data) };
}

export async function runPaymentOutcome(collect, pins) {
  const frozen = structuredClone(pins);
  const observations = [];
  for (const { id } of plan(frozen)) {
    const trace = await collect(id);
    if (trace === undefined) throw Error('Missing observation for ' + id);
    observations.push(structuredClone(trace));
  }
  return report(frozen, observations);
}

export function verifyPaymentOutcome(record, pins, retainedSha256) {
  validate(hash, retainedSha256);
  if (record.reportSha256 !== retainedSha256) throw Error('Payment report differs from retained digest');
  const expected = report(pins, record.attempts.map(attempt => attempt.trace));
  if (!equal(record, expected)) throw Error('Incomplete, altered or mismatched payment evidence');
  return expected.summary;
}
