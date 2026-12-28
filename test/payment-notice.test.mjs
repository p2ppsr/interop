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

for (const [source, repaired, sha] of [
  ['route-check', 'observation', '54041cb5e8e67b3de9c8efc3238c3509ccc4f40b416cc8080f3916c42c40f842'],
  ['single-attempt', 'single-attempt', 'ffb93ff783d1588fff97f04ce7c47f2875cf31f781092cbcc2b75a359cd70695']
]) test('the separate Rust control preserves both original failures on ' + source, async () => {
  const { readFile } = await import('node:fs/promises');
  const { digest, hashJson } = await import('../src/json.mjs');
  const dir = new URL('../infra/payments/', import.meta.url);
  const load = file => readFile(new URL(file, dir));
  const original = JSON.parse(await load('peerpay-notice/observations/2026-12-22/' + source + '.json'));
  verifyObservation(original);
  assert.equal(original.client.sha256, sha);
  const prior = JSON.parse(await load('peerpay-notice/observations/2026-12-22/revised.json'));
  for (const key of ['serverIdGate', 'handcash', 'driver', 'probeSha256', 'sdk', 'profile', 'summary']) {
    assert.deepEqual(original[key], prior[key], key);
  }
  const repair = JSON.parse(await load('peerpay-vendor/' + repaired + '.json'));
  assert.equal(repair.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(repair.profile, 'additional-rust-repair');
  assert.notEqual(repair.probeSha256, original.probeSha256);
  assert.equal(repair.clientSha256, original.client.sha256);
  assert.equal(repair.originalAttemptsSha256, original.attemptsSha256);
  assert.equal(repair.serverIdGate, original.serverIdGate);
  assert.equal(repair.handcash, original.handcash);
  assert.equal(repair.attemptsSha256, hashJson(repair.attempts));
  for (const name of ['payment.rs', 'prepare.sh', 'run.mjs']) {
    // The archived first runner is in 7a2d1f7. The current runner additionally accepts the second pack.
    if (repaired === 'observation' && name === 'run.mjs') {
      assert.equal(repair.driver[name], 'a9ceb87c1ecefde68b40abd833868dd65f734c5f5a54a957c685c3391331e354');
    } else {
      assert.equal(repair.driver[name], digest(await load('peerpay-vendor/' + name)));
    }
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

test('an interrupted HTTP fallback preserves one original and never silently reposts on the revised client', async () => {
  const { readFile } = await import('node:fs/promises');
  const { digest, hashJson } = await import('../src/json.mjs');
  const dir = new URL('../infra/payments/peerpay-notice/', import.meta.url);
  const read = name => readFile(new URL(name, dir));
  const report = async name => JSON.parse(await read('observations/2026-12-22/' + name + '.json'));
  for (const [file, source, posts, status, outcome] of [
    ['fallback-base', 'published', 2, '409', 'FAIL'],
    ['fallback-review', 'single-attempt', 1, '503', 'PASS']
  ]) {
    const observed = await report(file);
    assert.equal(observed.claim, 'LAB_SELF_TEST_ONLY');
    assert.deepEqual(observed.client, (await report(source)).client);
    assert.equal(observed.driver, digest(await read('fallback.mjs')));
    assert.equal(observed.relay, digest(await read('relay.mjs')));
    assert.equal(observed.fixture, digest(await read('fixture.mjs')));
    assert.equal(observed.attemptsSha256, hashJson(observed.attempts));
    assert.deepEqual(observed.attempts, [1, 2].map(repetition => ({
      repetition, joins: 1, posts, status, signatures: 1, credits: 1, acknowledgements: 1, outcome
    })));
  }
});

test('a second host selection or unavailable directory cannot fund another advertisement', async () => {
  const { readFile } = await import('node:fs/promises');
  const { digest, hashJson } = await import('../src/json.mjs');
  const dir = new URL('../infra/payments/peerpay-notice/', import.meta.url);
  const read = name => readFile(new URL(name, dir));
  const report = async name => JSON.parse(await read('observations/2026-12-22/' + name + '.json'));
  for (const [file, comparison, revised] of [
    ['anointment-base', 'published', false], ['anointment-review', 'single-attempt', true]
  ]) {
    const result = await report(file);
    assert.equal(result.claim, 'LAB_SELF_TEST_ONLY');
    assert.equal(result.externalRequests, 0);
    assert.deepEqual(result.client, (await report(comparison)).client);
    assert.equal(result.driver, digest(await read('anointment.mjs')));
    assert.equal(result.attemptsSha256, hashJson(result.attempts));
    assert.deepEqual(result.attempts, [1, 2].map(repetition => ({
      repetition, wrongSignerRejected: true, verifiedRoutes: 1,
      pages: revised ? [0, 1] : [0], reused: revised,
      repeatFundingRequests: revised ? 0 : 1, outageFundingRequests: revised ? 0 : 1,
      outcome: revised ? 'PASS' : 'FAIL'
    })));
  }
});
