// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { cases, summarize, unchanged, verifyObservation } from '../infra/payments/peerpay-notice/matrix.mjs';

function control() {
  const rows = [1, 2].flatMap(repetition => cases.map(name => {
    const row = { name, repetition, outcome: 'PASS' };
    if (unchanged.includes(name)) {
      row.outcome = 'FAIL';
      row.reason = 'Rust did not recover a usable payment';
      if (name === 'rust-ts-original-request') {
        row.http = 400;
        row.primary = { status: 400, code: 'ERR_MESSAGEID_REQUIRED' };
        row.code = 'ERR_MESSAGEID_REQUIRED';
        row.reason = 'Relay rejected the unmodified Rust request';
      }
    }
    return row;
  }));
  return { profile: 'candidate', ...summarize(rows) };
}

test('the provisional notice matrix retains failures on both unmodified vendor paths', () => {
  const result = control();
  assert.deepEqual(result.summary, { PASS: 42, FAIL: 4, BLOCKED: 0 });
  verifyObservation(result);
  for (const edit of [
    row => { row.outcome = 'PASS'; },
    row => { row.reason = 'different cause'; }
  ]) {
    const rows = structuredClone(result.attempts);
    edit(rows.find(r => r.name === 'ts-rust-original'));
    assert.throws(() => verifyObservation({ profile: 'candidate', ...summarize(rows) }));
  }
});

test('notice evidence rejects omitted, repeated, altered or unsupported cells', () => {
  const result = control();
  const rows = result.attempts;
  assert.throws(() => summarize(rows.slice(1)));
  assert.throws(() => summarize([rows[1], ...rows.slice(1)]));
  rows[0].outcome = 'UNCHECKED';
  assert.throws(() => summarize(rows));
  rows[0].outcome = 'BLOCKED';
  rows[0].reason = 'no wallet';
  assert.throws(() => verifyObservation(result));
  assert.throws(() => verifyObservation({ profile: 'candidate', ...summarize(rows) }));
});

test('published and provisional observations use the same driver, Rust binary and ID gate', async () => {
  const { readFile } = await import('node:fs/promises');
  const observations = new URL('../infra/payments/peerpay-notice/observations/2026-12-22/', import.meta.url);
  async function load(profile) {
    const result = JSON.parse(await readFile(new URL(profile + '.json', observations), 'utf8'));
    assert.equal(result.profile, profile);
    assert.equal(result.claim, 'LAB_SELF_TEST_ONLY');
    verifyObservation(result);
    return result;
  }
  const published = await load('published');
  const candidate = await load('candidate');
  assert.equal(published.client.version, '2.9.0');
  assert.equal(candidate.client.sha256, 'e01c0f05d6f46e916b315753ed9c38f674ceff96f54ba3538bbd9cb37656a44f');
  for (const key of ['driver', 'driverSha256', 'probeSha256', 'serverIdGate', 'handcash', 'sdk', 'node', 'platform']) {
    assert.deepEqual(candidate[key], published[key], key);
  }
  for (const { name, observed, rustChildVerified, innerBodyParsed } of candidate.attempts) {
    if (name === 'ts-rust-brc2-control') {
      assert.equal(innerBodyParsed, true);
      assert.equal(rustChildVerified, true);
      assert.deepEqual(observed.requests, ['/sendMessage', '/listMessages']);
    }
    if (name === 'rust-ts-brc2-control') assert.equal(observed.credits, 1);
    if (name === 'interrupted-ack-and-restart') {
      assert.deepEqual([observed.writes, observed.signatures, observed.credits], [1, 1, 1]);
      assert.deepEqual(observed.acknowledgments, ['interrupted', 'confirmed']);
    }
  }
});

test('revised notice client repeats the prior controls and original path failures', async () => {
  const { readFile } = await import('node:fs/promises');
  const dir = new URL('../infra/payments/peerpay-notice/observations/2026-12-22/', import.meta.url);
  const original = JSON.parse(await readFile(new URL('candidate.json', dir)));
  const revised = JSON.parse(await readFile(new URL('revised.json', dir)));
  verifyObservation(revised);
  assert.equal(revised.client.sha256, '63b5c6e7ddc96bd8cece849fc0e024c2ba40e0addd29aa7a84c9e17f2ba0390b');
  for (const field of ['claim', 'profile', 'driver', 'probeSha256', 'serverIdGate', 'handcash', 'sdk', 'node', 'platform']) {
    assert.deepEqual(revised[field], original[field], field);
  }
  // Each synthetic payment carries fresh key derivation fields.
  const comparable = observation => observation.attempts.map(({ output, ...row }) => row);
  assert.deepEqual(comparable(revised), comparable(original));
});

test('the Rust repair is a separate control on the same TS client and both original failures remain', async () => {
  const { readFile } = await import('node:fs/promises');
  const { digest, hashJson } = await import('../src/json.mjs');
  const dir = new URL('../infra/payments/', import.meta.url);
  const load = file => readFile(new URL(file, dir));
  const original = JSON.parse(await load('peerpay-notice/observations/2026-12-22/route-check.json'));
  verifyObservation(original);
  assert.equal(original.client.sha256, '54041cb5e8e67b3de9c8efc3238c3509ccc4f40b416cc8080f3916c42c40f842');
  const prior = JSON.parse(await load('peerpay-notice/observations/2026-12-22/revised.json'));
  for (const key of ['serverIdGate', 'handcash', 'driver', 'probeSha256', 'sdk', 'profile', 'summary']) {
    assert.deepEqual(original[key], prior[key], key);
  }
  const repair = JSON.parse(await load('peerpay-vendor/observation.json'));
  assert.equal(repair.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(repair.profile, 'additional-rust-repair');
  assert.notEqual(repair.probeSha256, original.probeSha256);
  assert.equal(repair.clientSha256, original.client.sha256);
  assert.equal(repair.originalAttemptsSha256, original.attemptsSha256);
  assert.equal(repair.serverIdGate, original.serverIdGate);
  assert.equal(repair.handcash, original.handcash);
  assert.equal(repair.attemptsSha256, hashJson(repair.attempts));
  for (const name of ['payment.rs', 'prepare.sh', 'run.mjs']) {
    assert.equal(repair.driver[name], digest(await load('peerpay-vendor/' + name)));
  }
  assert.deepEqual(repair.attempts.map(r => [r.repetition, r.direction]), [
    [1, 'ts-rust'], [1, 'rust-ts'], [2, 'ts-rust'], [2, 'rust-ts']
  ]);
  for (const row of repair.attempts) {
    assert.equal(row.outcome, 'PASS');
    assert.equal(row.acknowledgements, 1);
    assert.equal(row.requests.filter(r => r === '/acknowledgeMessage').length, 1);
    if (row.direction === 'ts-rust') {
      assert.match(row.output, /^[0-9a-f]{64}:0$/);
      assert.equal(row.rustChildVerified, true);
      assert.equal(row.tsSignatures, 1);
    } else {
      assert.match(row.output, /^[0-9a-f]{64}:1$/);
      assert.equal(row.credits, 1);
      assert.equal(row.primaryRetained, true);
      assert.equal(row.retriedPostsRefused, 2);
    }
  }
});
