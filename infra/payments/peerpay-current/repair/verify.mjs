// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digest, hashJson, parseJson, equal } from '../../../../src/json.mjs';

const read = file => readFileSync(new URL(file, import.meta.url));
const pins = parseJson(read('pins.json'));
export const profiles = ['baseline', 'repair'];

export function receipt(data) {
  const files = ['pins.json', 'run.mjs', 'verify.mjs', 'prepare.py', '../observation.json', '../Cargo.lock',
    '../../peerpay-notice/relay.mjs', '../../peerpay-notice/fixture.mjs', '../../peerpay-notice/peerpay.rs',
    '../../peerpay-notice/package-lock.json'];
  const driver = hashJson(files.map(file => [file, digest(read(file))]));
  const payload = { claim: 'LAB_SELF_TEST_ONLY', schema: 'peerpay-notice-ids@1', pins, driver, ...data };
  return { payload, sha256: hashJson(payload) };
}

export function verify(report) {
  const { artifacts, probes, rows, latest, runtime } = report.payload;
  assert.ok(equal(report, receipt({ artifacts, probes, rows, latest, runtime })), 'Changed receipt or drivers');
  assert.ok(equal(artifacts, parseJson(read('../observation.json')).artifacts), 'Unexpected TS dependencies');
  assert.equal(latest, '7e5491a0fcff024db536de81f0f179812e28352e');
  assert.match(runtime[0], /^v24\./);
  assert.equal(runtime.length, 3);
  assert.ok(equal(Object.keys(probes).sort(), profiles));
  assert.notEqual(probes.baseline, probes.repair);
  const prior = parseJson(read('../observation.json')).attempts;
  const expected = [];
  for (const profile of profiles) {
    assert.match(probes[profile], /^[0-9a-f]{64}$/);
    for (const repetition of [1, 2]) {
      const { original } = prior.find(r => r.repetition === repetition && r.direction === 'rust-ts');
      const sent = { profile, repetition, direction: 'rust-ts', original };
      const control = { profile, repetition, direction: 'id-control', original };
      const rejected = { payment: 'ERR_MESSAGEID_REQUIRED', credits: 0, acknowledgements: 0, retained: [] };
      const accepted = { verifiedSpend: true, credits: 1, acknowledgements: 1, outcome: 'PASS' };
      expected.push({ profile, repetition, direction: 'ts-rust', outputIndex: 0, verifiedSpend: true, outcome: 'PASS' });
      if (profile === 'baseline') {
        expected.push({ ...sent, ...rejected, primary: rejected.payment, outcome: 'FAIL' },
          { ...control, ...accepted, payment: 200, retained: [] });
      } else {
        expected.push({ ...sent, ...accepted, primary: 200, slimRetry: 'ERR_DUPLICATE_MESSAGE',
          lostReply: 'ERR_REPLY_INTERRUPTED', payment: 'ERR_DUPLICATE_MESSAGE', retained: ['inbox'] },
          { ...control, ...rejected, outcome: 'PASS' });
      }
    }
  }
  assert.ok(equal(rows, expected), 'Unexpected delivery, spend or control observation');
  return { PASS: rows.filter(r => r.outcome === 'PASS').length, FAIL: rows.filter(r => r.outcome === 'FAIL').length };
}

if (import.meta.main) console.log(verify(parseJson(readFileSync(process.argv[2]))));
