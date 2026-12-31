// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Synthetic issuance, receipt and return with two dependency sets.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { canonical, digest, equal, hashJson, parseJson } from '../../../src/json.mjs';

const files = ['bindings.mjs', '../onecolor/provider.mjs', '../onecolor/wallet.mjs', '../../../src/json.mjs'];
const read = file => readFileSync(new URL(file, import.meta.url));
const names = { sdk: '@bsv/sdk', toolbox: '@bsv/wallet-toolbox-client' };
const claim = 'LAB_SELF_TEST_ONLY';
const lockHash = '059d0b853603135c7721b279bdb6adfd9a998b4fbb96b0f5c65a11b0bb9d3d83';
const node = 'v' + read('../../../.nvmrc').toString().trim();

export function pins(sdkVersion, sdkHash, toolboxVersion, toolboxHash) {
  const pin = (name, version, sha256) => {
    assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    assert.match(sha256, /^[0-9a-f]{64}$/);
    return { name, version, sha256 };
  };
  assert.notEqual(sdkHash, toolboxHash);
  return { sdk: pin(names.sdk, sdkVersion, sdkHash), toolbox: pin(names.toolbox, toolboxVersion, toolboxHash) };
}

// Project only two local archives. All transitive dependencies retain the stock lock.
export function project(candidate) {
  const stock = read('package-lock.json');
  assert.equal(digest(stock), lockHash, 'Review a changed wallet control before comparison');
  const lock = parseJson(stock);
  const manifest = parseJson(read('package.json'));
  assert.deepEqual(manifest.dependencies, lock.packages[''].dependencies);
  if (candidate) {
    const { sdk, toolbox } = candidate;
    assert.ok(equal(candidate, pins(sdk.version, sdk.sha256, toolbox.version, toolbox.sha256)));
    for (const [key, { name, version, sha256 }] of Object.entries(candidate)) {
      const resolved = 'file:' + key + '.tgz';
      const integrity = 'sha256-' + Buffer.from(sha256, 'hex').toString('base64');
      manifest.dependencies[name] = lock.packages[''].dependencies[name] = resolved;
      Object.assign(lock.packages['node_modules/' + name], { version, resolved, integrity });
    }
  }
  return { manifest, lock };
}

export function checkPackage(pkg, pin, entry) {
  assert.equal(pkg.name, pin.name);
  assert.equal(pkg.version, pin.version);
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta',
    'bundleDependencies', 'bundledDependencies']) {
    assert.ok(equal(pkg[field] ?? null, entry[field] ?? null), 'Review changed ' + pin.name + ' ' + field);
  }
}

export function receipt(candidate, trials) {
  const drivers = Object.fromEntries([...files, 'compare-bindings.mjs'].map(file => [file, digest(read(file))]));
  const lanes = ['control', 'candidate'].map(name => {
    const { lock } = project(name === 'candidate' ? candidate : undefined);
    const packages = Object.values(names).map(pkg => {
      const { version, integrity } = lock.packages['node_modules/' + pkg];
      return { name: pkg, version, integrity };
    });
    const observed = trials[name];
    assert.ok(Array.isArray(observed) && observed.length === 2);
    const attempts = observed.map(row => {
      const { received, returned } = row;
      assert.ok(equal(row, { claim, received, returned }));
      for (const pair of [received, returned]) {
        assert.ok(Array.isArray(pair) && pair.length === 2 && pair.every(x => Number.isSafeInteger(x) && x >= 0));
      }
      const verdict = equal([received, returned], [[71, 29], [80, 20]]) ? 'PASS' : 'FAIL';
      return { row, verdict };
    });
    return { name, packages, lock: hashJson(lock), attempts };
  });
  const payload = { schema: 'tpnil-isi8-bindings@1', claim, node, drivers, lockHash, candidate, lanes };
  return { payload, sha256: hashJson(payload) };
}

export function verify(record, candidate) {
  const trials = Object.fromEntries(record.payload.lanes.map(lane => [lane.name, lane.attempts.map(a => a.row)]));
  assert.ok(equal(record, receipt(candidate, trials)), 'Unexpected inputs, driver, trials or verdicts');
  return Object.fromEntries(record.payload.lanes.map(lane => [lane.name, lane.attempts.map(a => a.verdict)]));
}

function run(stack, candidate, archives) {
  assert.equal(process.version, node);
  const base = mkdtempSync(join(tmpdir(), 'isi8-bindings-'));
  try {
    const snapshots = files.map(file => [file, read(file)]);
    const bundles = {};
    for (const [key, pin] of Object.entries(candidate)) {
      const bytes = readFileSync(archives[key]);
      assert.equal(digest(bytes), pin.sha256, pin.name + ' hash mismatch');
      const pkg = parseJson(execFileSync('tar', ['-xOzf', '-', 'package/package.json'], { input: bytes }));
      checkPackage(pkg, pin, project().lock.packages['node_modules/' + pin.name]);
      bundles[key] = bytes;
    }
    const trials = {};
    for (const lane of ['control', 'candidate']) {
      const cwd = join(base, lane, 'infra/payments/onecolor-wallet');
      for (const [file, bytes] of snapshots) {
        mkdirSync(dirname(join(cwd, file)), { recursive: true });
        writeFileSync(join(cwd, file), bytes);
      }
      const { manifest, lock } = project(lane === 'candidate' ? candidate : undefined);
      if (lane === 'candidate') {
        for (const [key, bytes] of Object.entries(bundles)) writeFileSync(join(cwd, key + '.tgz'), bytes);
      }
      writeFileSync(join(cwd, 'package.json'), canonical(manifest));
      writeFileSync(join(cwd, 'package-lock.json'), canonical(lock));
      execFileSync('npm', ['ci', '--offline', '--ignore-scripts', '--no-fund', '--no-audit'], { cwd });
      assert.deepEqual(parseJson(readFileSync(join(cwd, 'package-lock.json'))), lock);
      for (const [path, entry] of Object.entries(lock.packages)) {
        if (!path) continue;
        const pkg = JSON.parse(readFileSync(join(cwd, path, 'package.json')));
        assert.equal(pkg.version, entry.version, path);
        assert.equal(pkg.name, path.split('node_modules/').at(-1));
      }
      trials[lane] = [1, 2].map(() => parseJson(execFileSync(process.execPath, ['bindings.mjs', stack], { cwd })));
    }
    for (const [file, bytes] of snapshots) assert.deepEqual(read(file), bytes);
    return receipt(candidate, trials);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [stack, output, ...args] = process.argv.slice(2);
  const check = stack === '--verify';
  assert.ok(stack && output && args.length === (check ? 4 : 6),
    'Expected STACK OUTPUT SDK_TGZ VERSION SHA256 TOOLBOX_TGZ VERSION SHA256 or --verify OUTPUT VERSION SHA256 VERSION SHA256');
  if (!check) assert.ok(!existsSync(output), 'Choose a new receipt path');
  const archives = { sdk: args[0], toolbox: args[3] };
  const candidate = check ? pins(...args) : pins(args[1], args[2], args[4], args[5]);
  const record = check ? parseJson(readFileSync(output)) : run(resolve(stack), candidate, archives);
  const outcomes = verify(record, candidate);
  if (!check) writeFileSync(output, canonical(record) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ claim, outcomes }));
}
