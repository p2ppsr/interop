// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, hashJson } from '../../../src/json.mjs';

export const sdkVersion = '4.4.0';
export const lanes = { notice: 'peerpay-notice', storage: 'primary-selection', repair: 'peerpay-vendor' };
const references = {
  notices: ['notice', 'published', 'single-attempt'],
  anointment: ['notice', 'anointment-base', 'anointment-review'],
  fallback: ['notice', 'fallback-base', 'fallback-review'],
  selection: ['storage', 'published', 'known-transaction'],
  funded: ['storage', 'funded-published', 'funded-candidate'],
  rust: ['repair', null, 'single-attempt']
};
export const profiles = ['published', 'pinned', 'combined'];
export const read = file => JSON.parse(readFileSync(file));
const root = join(import.meta.dirname, '..');

export function expected(profile) {
  assert.ok(profiles.includes(profile));
  const column = profile === 'published' ? 1 : 2;
  return Object.fromEntries(Object.entries(references).filter(([, files]) => files[column]).map(([name, files]) => {
    const dir = join(root, lanes[files[0]]);
    const path = name === 'rust' ? dir : join(dir, 'observations/2026-12-22');
    return [name, read(join(path, files[column] + '.json'))];
  }));
}

// Only the TS sender creates fresh derivation data. Keep every output index,
// deterministic Rust outpoint, request sequence and observed side effect.
const randomized = new Set(['ts-local-control', 'ts-rust-original', 'ts-rust-brc2-control',
  'interrupted-ack-and-restart', 'ts-rust']);
export function semantics(report) {
  assert.equal(report.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(hashJson(report.attempts), report.attemptsSha256);
  return report.attempts.map(row => {
    if (!randomized.has(row.name ?? row.direction)) return row;
    assert.match(row.output, /^[a-f0-9]{64}:0$/);
    return { ...row, output: 'fresh:0' };
  });
}

export function verify(profile, reports, artifacts, locks) {
  const refs = expected(profile);
  const { notices, selection, funded, rust } = reports;
  const packed = profile !== 'published';
  assert.deepEqual(Object.keys(reports).sort(), Object.keys(refs).sort());
  const sdk = profile === 'combined';
  if (sdk) {
    assert.equal(artifacts.sdk.version, sdkVersion);
    assert.notEqual(locks.notice, refs.notices.driver['package-lock.json']);
    assert.notEqual(locks.storage, refs.funded.lockSha256);
  } else {
    assert.equal(locks.notice, refs.notices.driver['package-lock.json']);
    assert.equal(locks.storage, refs.funded.lockSha256);
  }
  assert.equal(notices.sdk, sdk ? sdkVersion : refs.notices.sdk);
  assert.equal(funded.sdk, sdk ? sdkVersion : refs.funded.sdk);
  assert.equal(notices.driverSha256, hashJson(notices.driver));
  assert.equal(notices.driver['package-lock.json'], locks.notice);
  for (const report of [selection, funded]) assert.equal(report.lockSha256, locks.storage);
  assert.equal(notices.probeSha256, artifacts.stock.sha256);
  assert.equal(notices.handcash, refs.notices.handcash);
  assert.equal(notices.serverIdGate, refs.notices.serverIdGate);
  if (packed) {
    assert.notEqual(artifacts.stock.sha256, artifacts.repair.sha256);
    assert.equal(rust.probeSha256, artifacts.repair.sha256);
    assert.equal(rust.clientSha256, artifacts.message.sha256);
    assert.equal(rust.originalAttemptsSha256, notices.attemptsSha256);
    assert.equal(rust.serverIdGate, notices.serverIdGate);
    assert.equal(rust.handcash, notices.handcash);
  }
  const observations = {};
  for (const [name, ref] of Object.entries(refs)) {
    const report = reports[name];
    assert.equal(report.profile, ref.profile);
    if (name !== 'rust') {
      const pack = references[name][0] === 'storage' ? artifacts.toolbox : artifacts.message;
      assert.deepEqual(report.client, packed ? { name: pack.name, sha256: pack.sha256 } : ref.client);
    }
    assert.equal(report.schema, ref.schema);
    assert.equal(report.externalRequests, ref.externalRequests);
    assert.deepEqual(report.summary, ref.summary);
    const actual = semantics(report);
    assert.deepEqual(actual, semantics(ref), name + ' changed. Review the retained attempts.');
    const counts = { PASS: 0, FAIL: 0, BLOCKED: 0 };
    for (const row of actual) counts[row.outcome]++;
    observations[name] = { counts, reportSha256: hashJson(report), semanticSha256: hashJson(actual) };
  }
  return observations;
}

export function artifact(name, bytes, sha256) {
  assert.match(sha256, /^[0-9a-f]{64}$/);
  assert.equal(digest(bytes), sha256, name + ' SHA-256 mismatch');
  return { name, sha256 };
}
