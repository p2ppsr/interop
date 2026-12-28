// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Trusted local tarballs and probes. No package scripts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { digest } from '../../../src/json.mjs';
import { artifact, expected, lanes, profiles, read, sdkVersion, verify } from './verify.mjs';

const [stack, destination, ...args] = process.argv.slice(2);
assert.ok(stack && destination && args.length === 10,
  'Usage: node run.mjs STACK NEW_DIR SDK SHA256 TOOLBOX_CLIENT SHA256 MESSAGE_CLIENT SHA256 STOCK SHA256 REPAIR SHA256');
const output = resolve(destination);
mkdirSync(output, { mode: 0o700 });
const scratch = mkdtempSync(join(output, '.scratch-'));
const source = join(import.meta.dirname, '..');
const write = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const hashFile = file => digest(readFileSync(file));
const inputs = {
  sdk: '@bsv/sdk', toolbox: '@bsv/wallet-toolbox-client', message: '@bsv/message-box-client',
  stock: 'stock-probe', repair: 'repair-probe'
};
const files = {}, artifacts = {};
const record = {
  schema: 'tpnil-payment-packed-candidate@1', claim: 'LAB_SELF_TEST_ONLY',
  node: process.version, platform: process.platform + '-' + process.arch,
  driver: Object.fromEntries(['run.mjs', 'verify.mjs'].map(name => [name, hashFile(join(import.meta.dirname, name))])),
  artifacts, profiles: {}
};

function stageInputs() {
  // Verify every artifact before executing even the first probe. All lanes
  // consume private snapshots of the same bytes, including the two probes.
  for (const [key, name] of Object.entries(inputs)) {
    const bytes = readFileSync(args.shift());
    artifacts[key] = artifact(name, bytes, args.shift());
    const pack = name.startsWith('@');
    files[key] = join(scratch, pack ? key + '.tgz' : key);
    writeFileSync(files[key], bytes, { mode: pack ? 0o400 : 0o500, flag: 'wx' });
  }
  assert.notEqual(artifacts.stock.sha256, artifacts.repair.sha256, 'Distinct Rust probes required');
  for (const key of ['sdk', 'toolbox', 'message']) {
    const manifest = JSON.parse(execFileSync('tar', ['-xOzf', files[key], 'package/package.json']));
    assert.equal(manifest.name, inputs[key]);
    assert.ok(manifest.version);
    artifacts[key].version = manifest.version;
  }
  assert.equal(artifacts.sdk.version, sdkVersion);
}

// The original funded verifier pins its SDK. Rebind only that assertion in
// the disposable combined copy. Preserve and check all outcome assertions.
function bindSdk(dir) {
  const manifest = read(join(dir, 'package.json'));
  const lock = read(join(dir, 'package-lock.json'));
  const bytes = readFileSync(files.sdk);
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  copyFileSync(files.sdk, join(dir, 'sdk.tgz'));
  manifest.dependencies[inputs.sdk] = 'file:sdk.tgz';
  lock.packages[''].dependencies[inputs.sdk] = 'file:sdk.tgz';
  lock.packages['node_modules/@bsv/sdk'] = { version: sdkVersion, resolved: 'file:sdk.tgz', integrity };
  for (const [name, data] of [['package.json', manifest], ['package-lock.json', lock]]) {
    writeFileSync(join(dir, name), JSON.stringify(data, null, 2) + '\n');
  }
}

function prepare(profile, work) {
  const paths = {}, locks = {};
  mkdirSync(join(work, 'src'), { recursive: true });
  copyFileSync(join(source, '../../src/json.mjs'), join(work, 'src/json.mjs'));
  const drivers = {
    notice: ['run.mjs', 'anointment.mjs', 'fallback.mjs', 'exercise.mjs', 'fixture.mjs', 'relay.mjs',
      'matrix.mjs', 'prepare.sh', 'peerpay.rs', 'Cargo.lock'],
    storage: ['run.mjs', 'verify.mjs', 'funded-spend.mjs', 'verify-funded.mjs'],
    repair: ['run.mjs', 'prepare.sh', 'payment.rs']
  };
  for (const [id, lane] of Object.entries(lanes)) {
    const dir = join(work, 'infra/payments', lane);
    paths[id] = dir;
    mkdirSync(dir, { recursive: true });
    const copy = file => copyFileSync(join(source, lane, file), join(dir, file));
    drivers[id].forEach(copy);
    if (id === 'repair') continue;
    copy('package.json');
    copy('package-lock.json');
    const original = read(join(dir, 'package.json')).dependencies[inputs.sdk];
    if (profile === 'combined') {
      bindSdk(dir);
      if (id === 'storage') {
        const file = join(dir, 'verify-funded.mjs');
        const originalVerifier = readFileSync(file, 'utf8');
        const pin = "assert.equal(report.sdk, '" + original + "');";
        assert.equal(originalVerifier.split(pin).length, 2, 'Review the funded verifier SDK pin');
        writeFileSync(file, originalVerifier.replace(pin, "assert.equal(report.sdk, '" + sdkVersion + "');"));
      }
    }
    locks[id] = hashFile(join(dir, 'package-lock.json'));
    execFileSync('npm', ['ci', '--offline', '--ignore-scripts', '--no-fund', '--no-audit',
      '--no-update-notifier', '--logs-dir=' + work], { cwd: dir, stdio: 'inherit', timeout: 120000 });
    assert.equal(hashFile(join(dir, 'package-lock.json')), locks[id]);
    const sdk = read(join(dir, 'node_modules/@bsv/sdk/package.json'));
    assert.equal(sdk.name, inputs.sdk);
    assert.equal(sdk.version, profile === 'combined' ? sdkVersion : original);
  }
  const observations = join(paths.notice, 'observations/2026-12-22');
  mkdirSync(observations, { recursive: true });
  // The vendor driver reads this second historical entry alongside the
  // current notice report. Only the current report may supply its parent.
  const route = 'observations/2026-12-22/route-check.json';
  copyFileSync(join(source, lanes.notice, route), join(paths.notice, route));
  return { ...paths, observations, locks };
}

function replay(profile) {
  const dir = join(output, profile);
  mkdirSync(dir);
  const { notice, storage, repair, observations, locks } = prepare(profile, join(scratch, profile));
  const packed = profile !== 'published';
  const stackDir = resolve(stack);
  const report = name => join(dir, name + '.json');
  const pack = key => packed ? [files[key], artifacts[key].sha256] : [];
  const message = packed ? [files.message] : [];
  const run = (lane, script, ...params) =>
    execFileSync(process.execPath, [join(lane, script), ...params], { cwd: lane, stdio: 'inherit', timeout: 120000 });
  run(storage, 'run.mjs', report('selection'), ...pack('toolbox'));
  run(storage, 'funded-spend.mjs', report('funded'), ...pack('toolbox'));
  run(notice, 'run.mjs', stackDir, files.stock, report('notices'), ...pack('message'));
  copyFileSync(report('notices'), join(observations, packed ? 'single-attempt.json' : 'published.json'));
  run(notice, 'fallback.mjs', stackDir, report('fallback'), ...message);
  run(notice, 'anointment.mjs', report('anointment'), ...message);
  if (packed) run(repair, 'run.mjs', stackDir, files.repair, files.message, report('rust'));
  const reports = Object.fromEntries(Object.keys(expected(profile)).map(name => [name, read(report(name))]));
  return { locks, observations: verify(profile, reports, artifacts, locks) };
}

try {
  stageInputs();
  for (const profile of profiles) {
    console.log('Replaying', profile);
    record.profiles[profile] = replay(profile);
  }
  for (const [name, observation] of Object.entries(record.profiles.pinned.observations)) {
    assert.equal(record.profiles.combined.observations[name].semanticSha256, observation.semanticSha256);
  }
  record.completed = new Date().toISOString();
} finally {
  rmSync(scratch, { recursive: true, force: true });
  write(join(output, 'comparison.json'), record);
  if (record.completed) console.log('Matching semantic results. Inspect stock failures in comparison.json.');
}
