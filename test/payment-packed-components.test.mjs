// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { canonical, digest, equal, hashJson, parseJson } from '../src/json.mjs';
import { checkArchive, pins, project, receipt, verify } from '../infra/payments/packed-candidate/compare.mjs';
import { expected, sdkVersion } from '../infra/payments/packed-candidate/verify.mjs';

const args = ['4.5.0', 'a'.repeat(64), '3.2.0', 'b'.repeat(64), '2.10.1', 'c'.repeat(64)];
const current = pins(...args);
const next = pins('4.5.1', 'd'.repeat(64), '3.2.1', 'e'.repeat(64), '2.11.0', 'f'.repeat(64));

function fixtures(candidate) {
  const trials = {};
  for (const profile of ['control', 'candidate']) {
    const packed = profile === 'candidate';
    const { selection, funded, fallback, anointment } = expected(packed ? 'combined' : 'published');
    const storage = project('storage', packed ? candidate : null);
    const notice = project('notice', packed ? candidate : null);
    for (const [report, run, check] of [[selection, 'run.mjs', 'verify.mjs'],
      [funded, 'funded-spend.mjs', 'verify-funded.mjs']]) {
      report.driverSha256 = digest(storage.drivers[run]);
      report.verifierSha256 = digest(storage.drivers[check]);
      report.lockSha256 = digest(storage.lockBytes);
      if (packed) report.client = { name: candidate.toolbox.name, sha256: candidate.toolbox.sha256 };
    }
    fallback.driver = digest(notice.drivers['fallback.mjs']);
    fallback.fixture = digest(notice.drivers['fixture.mjs']);
    fallback.relay = digest(notice.drivers['relay.mjs']);
    if (packed) {
      funded.sdk = candidate.sdk.version;
      anointment.lockSha256 = fallback.lockSha256 = digest(notice.lockBytes);
      anointment.client = fallback.client = { name: candidate.message.name, sha256: candidate.message.sha256 };
      delete anointment.completed;
      anointment.version = candidate.message.version;
      anointment.schema = 'tpnil-advertisement-reuse@1';
      anointment.driver = digest(notice.drivers['advertisement.mjs']);
      anointment.attempts = anointment.attempts.flatMap(({ reused, ...row }) => [
        { ...row, ambiguous: false, refused: true, outageLookups: 1, decision: 'reused' },
        { ...row, ambiguous: true, refused: true, outageLookups: 1, decision: 'unresolved' }
      ]);
      anointment.attemptsSha256 = hashJson(anointment.attempts);
    }
    trials[profile] = { selection, funded, anointment, fallback };
  }
  return trials;
}

test('current and next package identities compare with unchanged control dependencies and separate outcomes', () => {
  assert.equal(sdkVersion, '4.4.0');
  for (const candidate of [current, next]) {
    for (const lane of ['notice', 'storage']) {
      const { packages } = project(lane).lock;
      const projected = project(lane, candidate).lock.packages;
      const changed = Object.keys(packages).filter(k => !equal(projected[k], packages[k]));
      assert.deepEqual(changed.sort(), ['', 'node_modules/@bsv/sdk',
        'node_modules/' + candidate[lane === 'notice' ? 'message' : 'toolbox'].name].sort());
    }
    const record = parseJson(canonical(receipt(candidate, fixtures(candidate))));
    assert.ok(equal(verify(record, candidate), {
      control: { PASS: 8, FAIL: 22, BLOCKED: 0 }, candidate: { PASS: 32, FAIL: 0, BLOCKED: 0 }
    }));
  }
});

test('receipt and lock identities reject swapped packages, changed dependencies and missing evidence', () => {
  const entry = project('storage').lock.packages['node_modules/@bsv/wallet-toolbox-client'];
  const pkg = { ...entry, name: current.toolbox.name, version: current.toolbox.version };
  checkArchive(pkg, current.toolbox, entry);
  for (const change of [{ dependencies: {} }, { version: '3.1.0' }, { name: current.sdk.name }]) {
    assert.throws(() => checkArchive({ ...pkg, ...change }, current.toolbox, entry));
  }
  assert.throws(() => pins('latest', ...args.slice(1)));
  assert.throws(() => pins(args[0], args[3], ...args.slice(2)));
  const record = receipt(current, fixtures(current));
  assert.throws(() => verify(record, next));
  record.payload.results.candidate.builds.storage.lock = '0'.repeat(64);
  record.sha256 = hashJson(record.payload);
  assert.throws(() => verify(record, current));
  const trials = fixtures(current);
  trials.candidate.anointment.summary = { FAIL: 4 };
  assert.throws(() => receipt(current, trials));
  delete trials.candidate.anointment.summary;
  delete trials.control.funded;
  assert.throws(() => receipt(current, trials));
});

test('a rehashed extra credit, repeated funding request, false reuse, missing page or lost history fails review', () => {
  for (const [key, mutate] of [
    ['fallback', rows => rows[0].credits++],
    ['anointment', rows => rows[0].outageFundingRequests++],
    ['anointment', rows => { rows[0].outageLookups = 0; }],
    ['anointment', rows => { rows[1].refused = false; }],
    ['anointment', rows => { rows[1].decision = 'reused'; }],
    ['anointment', rows => { rows[1].pages = [0]; }],
    ['selection', rows => { rows[0].reopened.recordsIntact = false; }],
    ['funded', rows => rows[0].validatedChildren++]
  ]) {
    const trials = fixtures(current);
    const report = trials.candidate[key];
    mutate(report.attempts);
    report.attemptsSha256 = hashJson(report.attempts);
    assert.throws(() => receipt(current, trials));
  }
});

test('each candidate notice report binds its own SDK dependency lock', () => {
  const ordinary = fixtures(current);
  for (const sdkVersion of ['4.5.0', '4.5.1']) {
    const alternative = pins(sdkVersion, 'd'.repeat(64), ...args.slice(2));
    const changedSdk = fixtures(alternative);
    for (const name of ['anointment', 'fallback']) {
      const pristine = ordinary.candidate[name];
      assert.deepEqual(pristine.client, changedSdk.candidate[name].client);
      assert.notEqual(pristine.lockSha256, changedSdk.candidate[name].lockSha256);
      const missing = { ...pristine };
      delete missing.lockSha256;
      for (const report of [
        missing,
        { ...pristine, lockSha256: '0'.repeat(64) },
        changedSdk.candidate[name]
      ]) {
        const trials = fixtures(current);
        trials.candidate[name] = report;
        assert.throws(() => receipt(current, trials), /notice dependency lock/);
        const record = receipt(current, fixtures(current));
        record.payload.results.candidate.reports[name] = report;
        record.sha256 = hashJson(record.payload);
        assert.throws(() => verify(record, current), /notice dependency lock/);
      }
    }
  }
});
