// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Synthetic spends and loopback delivery in new package trees.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonical, digest, equal, hashJson, parseJson } from '../../../src/json.mjs';
import { expected, lanes, semantics } from './verify.mjs';

const names = { sdk: '@bsv/sdk', toolbox: '@bsv/wallet-toolbox-client', message: '@bsv/message-box-client' };
const jobs = {
  selection: ['storage', 'run.mjs'], funded: ['storage', 'funded-spend.mjs'],
  anointment: ['notice', 'anointment.mjs'], fallback: ['notice', 'fallback.mjs']
};
const clients = { storage: 'toolbox', notice: 'message' };
const files = {
  storage: ['run.mjs', 'verify.mjs', 'funded-spend.mjs', 'verify-funded.mjs'],
  notice: ['anointment.mjs', 'fallback.mjs', 'relay.mjs', 'fixture.mjs']
};
const read = file => readFileSync(new URL(file, import.meta.url));
const node = 'v' + read('../../../.nvmrc').toString().trim();
const locks = { storage: '7ed37f9ca49f87728364f1860b74ffcbf98344fb266d93b61ac18d8929d6a572',
  notice: '35b9b8fde6b33e9c88cccf869744115b8d69418f4af2238f90f6ed02f388e1c2' };
const claim = 'LAB_SELF_TEST_ONLY';
const profiles = ['control', 'candidate'];

export function pins(...args) {
  assert.equal(args.length, 6);
  const entries = Object.entries(names).map(([key, name], i) => {
    const [version, sha256] = args.slice(i * 2, i * 2 + 2);
    assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    assert.match(sha256, /^[0-9a-f]{64}$/);
    return [key, { name, version, sha256 }];
  });
  assert.equal(new Set(entries.map(([, pin]) => pin.sha256)).size, 3);
  return Object.fromEntries(entries);
}

// Preserve the two original dependencies and every transitive pin in the control.
// A candidate may replace only the SDK and the client used by that driver.
export function project(lane, candidate) {
  const file = name => read('../' + lanes[lane] + '/' + name);
  const original = file('package-lock.json');
  assert.equal(digest(original), locks[lane], 'Review the changed control lock');
  const lock = parseJson(original);
  const manifest = parseJson(file('package.json'));
  assert.ok(equal(manifest.dependencies, lock.packages[''].dependencies));
  const drivers = Object.fromEntries(files[lane].map(name => [name, file(name)]));
  if (candidate) {
    for (const key of ['sdk', clients[lane]]) {
      const { name, version, sha256 } = candidate[key];
      const resolved = 'file:' + key + '.tgz';
      manifest.dependencies[name] = lock.packages[''].dependencies[name] = resolved;
      const integrity = 'sha256-' + Buffer.from(sha256, 'hex').toString('base64');
      Object.assign(lock.packages['node_modules/' + name], { version, integrity, resolved });
    }
    if (lane === 'notice') {
      drivers['advertisement.mjs'] = read('advertisement.mjs');
      const name = 'fallback.mjs';
      const original = drivers[name].toString();
      const anchor = "driver: digest(read('fallback.mjs')), relay:";
      assert.equal(original.split(anchor).length, 2, 'Review the changed notice report');
      drivers[name] = Buffer.from(original.replace(anchor,
        "lockSha256: digest(read('package-lock.json')), " + anchor));
    }
    if (lane === 'storage') {
      const name = 'verify-funded.mjs';
      const original = drivers[name].toString();
      const old = "assert.equal(report.sdk, '4.2.2');";
      assert.equal(original.split(old).length, 2, 'Review the changed spend verifier');
      drivers[name] = Buffer.from(original.replace(old, "assert.equal(report.sdk, '" + candidate.sdk.version + "');"));
    }
  }
  const lockBytes = candidate ? Buffer.from(canonical(lock)) : original;
  return { lock, manifest, lockBytes, drivers };
}

export function checkArchive(pkg, pin, entry) {
  assert.equal(pkg.name, pin.name);
  assert.equal(pkg.version, pin.version);
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta',
    'bundleDependencies', 'bundledDependencies']) {
    assert.ok(equal(pkg[key] ?? null, entry[key] ?? null), 'Review changed ' + pin.name + ' ' + key);
  }
}

function advertisementAttempts() {
  return [1, 2].flatMap(repetition => [false, true].map(ambiguous => ({
    repetition, ambiguous, wrongSignerRejected: true, verifiedRoutes: 1, pages: [0, 1],
    decision: ambiguous ? 'unresolved' : 'reused', refused: true, outageLookups: 1,
    repeatFundingRequests: 0, outageFundingRequests: 0, outcome: 'PASS'
  })));
}

export function receipt(candidate, trials) {
  const args = Object.keys(names).flatMap(k => [candidate[k].version, candidate[k].sha256]);
  assert.ok(equal(candidate, pins(...args)));
  assert.ok(equal(Object.keys(trials).sort(), [...profiles].sort()));
  const results = {};
  for (const profile of profiles) {
    const packed = profile === 'candidate';
    const refs = expected(packed ? 'combined' : 'published');
    const reports = trials[profile];
    assert.ok(equal(Object.keys(reports).sort(), Object.keys(jobs).sort()));
    const builds = {};
    for (const lane of Object.keys(files)) {
      const { lockBytes, drivers } = project(lane, packed ? candidate : undefined);
      builds[lane] = { lock: digest(lockBytes),
        drivers: Object.fromEntries(Object.entries(drivers).map(([name, bytes]) => [name, digest(bytes)])) };
    }
    const counts = { PASS: 0, FAIL: 0, BLOCKED: 0 };
    for (const [name, [lane, script]] of Object.entries(jobs)) {
      const observed = reports[name], ref = refs[name];
      const pack = candidate[clients[lane]];
      const { drivers, lock } = builds[lane];
      assert.ok(equal(observed.client, packed ? { name: pack.name, sha256: pack.sha256 } : ref.client));
      if (lane === 'storage') {
        assert.equal(observed.node, node);
        assert.equal(observed.driverSha256, drivers[script]);
        assert.equal(observed.verifierSha256, drivers[name === 'selection' ? 'verify.mjs' : 'verify-funded.mjs']);
        assert.equal(observed.lockSha256, lock);
        if (name === 'funded') assert.equal(observed.sdk, packed ? candidate.sdk.version : ref.sdk);
      } else {
        if (packed) assert.equal(observed.lockSha256, lock, name + ' changed notice dependency lock');
        if (packed && name === 'anointment') {
          assert.deepEqual(Object.keys(observed).sort(), ['attempts', 'attemptsSha256', 'claim', 'client',
            'driver', 'externalRequests', 'lockSha256', 'schema', 'version']);
          assert.equal(observed.driver, drivers['advertisement.mjs']);
          assert.equal(observed.schema, 'tpnil-advertisement-reuse@1');
          assert.equal(observed.version, pack.version);
          assert.equal(observed.externalRequests, 0);
          assert.ok(equal(semantics(observed), advertisementAttempts()), 'Review the retained advertisement decisions');
          counts.PASS += observed.attempts.length;
          continue;
        }
        assert.equal(observed.driver, drivers[script]);
        if (name === 'fallback') {
          assert.equal(observed.fixture, drivers['fixture.mjs']);
          assert.equal(observed.relay, drivers['relay.mjs']);
        }
      }
      for (const field of ['profile', 'schema', 'externalRequests', 'summary']) {
        if (ref[field] === undefined) assert.equal(observed[field], undefined);
        else assert.ok(equal(observed[field], ref[field]), name + ' changed ' + field);
      }
      const attempts = semantics(observed);
      assert.ok(equal(attempts, semantics(ref)), name + ' changed. Review the retained attempts.');
      for (const row of attempts) counts[row.outcome]++;
    }
    results[profile] = { builds, reports, counts };
  }
  const driver = hashJson(['compare.mjs', 'verify.mjs', '../../../src/json.mjs'].map(f => [f, digest(read(f))]));
  const payload = { schema: 'tpnil-packed-payment-components@1', claim, node, candidate, driver, results };
  return { payload, sha256: hashJson(payload) };
}

export function verify(record, candidate) {
  const trials = Object.fromEntries(profiles.map(k => [k, record.payload.results[k].reports]));
  assert.ok(equal(record, receipt(candidate, trials)), 'Changed inputs, drivers, reports or totals');
  return Object.fromEntries(profiles.map(k => [k, record.payload.results[k].counts]));
}

function execute(stack, output, candidate, paths) {
  assert.equal(process.version, node);
  const scratch = mkdtempSync(join(tmpdir(), 'packed-components-'));
  try {
    const archives = {};
    for (const [k, pin] of Object.entries(candidate)) {
      const bytes = readFileSync(paths[k]);
      assert.equal(digest(bytes), pin.sha256, pin.name + ' hash mismatch');
      const manifest = parseJson(execFileSync('tar', ['-xOzf', '-', 'package/package.json'], { input: bytes }));
      const lane = k === 'message' ? 'notice' : 'storage';
      checkArchive(manifest, pin, project(lane).lock.packages['node_modules/' + pin.name]);
      archives[k] = bytes;
    }
    const trials = {};
    for (const profile of profiles) {
      const packed = profile === 'candidate';
      const root = join(scratch, profile);
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(join(root, 'src/json.mjs'), read('../../../src/json.mjs'));
      const reports = trials[profile] = {};
      for (const [lane, key] of Object.entries(clients)) {
        const cwd = join(root, 'infra/payments', lanes[lane]);
        mkdirSync(cwd, { recursive: true });
        const { lock, manifest, lockBytes, drivers } = project(lane, packed ? candidate : undefined);
        for (const [file, bytes] of Object.entries(drivers)) writeFileSync(join(cwd, file), bytes);
        if (packed) for (const k of ['sdk', key]) writeFileSync(join(cwd, k + '.tgz'), archives[k]);
        writeFileSync(join(cwd, 'package.json'), canonical(manifest));
        writeFileSync(join(cwd, 'package-lock.json'), lockBytes);
        execFileSync('npm', ['ci', '--offline', '--ignore-scripts', '--no-fund', '--no-audit'], { cwd, timeout: 120000 });
        assert.equal(digest(readFileSync(join(cwd, 'package-lock.json'))), digest(lockBytes));
        for (const [path, entry] of Object.entries(lock.packages)) {
          if (!path) continue;
          const pkg = JSON.parse(readFileSync(join(cwd, path, 'package.json')));
          assert.equal(pkg.version, entry.version, path);
          assert.equal(pkg.name, path.split('node_modules/').at(-1));
        }
        if (lane === 'notice') {
          // Both isolated drivers read only the client identity from this descriptor.
          const dir = join(cwd, 'observations/2026-12-22');
          mkdirSync(dir, { recursive: true });
          const client = packed ? { name: candidate.message.name, sha256: candidate.message.sha256 }
            : expected('published').notices.client;
          writeFileSync(join(dir, packed ? 'single-attempt.json' : 'published.json'), canonical({ client }));
        }
        for (const [name, [target, script]] of Object.entries(jobs)) {
          if (target !== lane) continue;
          const report = join(output, profile + '-' + name + '.json');
          const modern = packed && name === 'anointment';
          const args = [modern ? 'advertisement.mjs' : script, ...(name === 'fallback' ? [stack] : []), report];
          if (packed && !modern) args.push(join(cwd, key + '.tgz'), ...(lane === 'storage' ? [candidate[key].sha256] : []));
          execFileSync(process.execPath, args, { cwd, stdio: 'inherit', timeout: 120000 });
          reports[name] = parseJson(readFileSync(report));
        }
      }
    }
    return receipt(candidate, trials);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [stack, dir, ...args] = process.argv.slice(2);
  const check = stack === '--verify';
  assert.ok(stack && dir && args.length === (check ? 6 : 9),
    'Expected STACK NEW_DIR (TARBALL VERSION SHA256) x3 or --verify DIR (VERSION SHA256) x3');
  const output = resolve(dir);
  const file = join(output, 'comparison.json');
  const candidate = pins(...(check ? args : args.filter((_, i) => i % 3 !== 0)));
  if (!check) mkdirSync(output, { mode: 0o700 });
  const paths = { sdk: args[0], toolbox: args[3], message: args[6] };
  const record = check ? parseJson(readFileSync(file)) : execute(resolve(stack), output, candidate, paths);
  const counts = verify(record, candidate);
  for (const profile of profiles) {
    for (const name of Object.keys(jobs)) {
      const raw = parseJson(readFileSync(join(output, profile + '-' + name + '.json')));
      assert.ok(equal(raw, record.payload.results[profile].reports[name]), 'Original report changed');
    }
  }
  if (!check) writeFileSync(file, canonical(record) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ claim, counts }));
}
