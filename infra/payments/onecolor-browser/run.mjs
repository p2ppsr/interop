// SPDX-License-Identifier: Apache-2.0
// Exercise the browser's own token verifier, permission dispatch and vault boundaries.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { canonical } from '../../../src/json.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const read = file => JSON.parse(readFileSync(file));
const revision = 'd25b8f275eb6fb2a58aef1d0f7652ae0e23d2f6a';
const lock = 'fe388a54edbde0520c27e04cbac962afce1767a7ee321cf32c962a587f47cf75';
const tests = ['__tests__/localpayVerify.test.ts', '__tests__/vault/guard.test.ts'];
const suites = 'd189d115a71f65044e91c1661d87fb0764ee2887d7ac8ac2edd7977f7e3ead81';
const inputs = read(new URL('inputs.json', import.meta.url));

function check(root, lane) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), revision);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(sha(readFileSync(join(root, 'package-lock.json'))), lock);
  for (const path of [...tests, 'package.json', 'babel.config.js']) {
    assert.equal(git('hash-object', path), git('rev-parse', 'HEAD:' + path));
  }
  for (const [name, pin] of Object.entries(inputs[lane])) {
    const dir = join(root, 'node_modules/@bsv', name);
    assert.equal(realpathSync(dir), dir);
    const pkg = read(join(dir, 'package.json'));
    assert.equal(pkg.name, '@bsv/' + (name === 'wallet-toolbox-client' ? 'wallet-toolbox-mobile' : name));
    assert.equal(pkg.version, pin.version);
    const hash = createHash('sha256');
    for (const path of readdirSync(dir, { recursive: true }).sort()) {
      const file = join(dir, path);
      if (statSync(file).isFile()) hash.update(path + '\0' + sha(readFileSync(file)) + '\n');
    }
    assert.equal(hash.digest('hex'), pin.digest, name + ': installed bytes changed');
  }
}

function run(root, lane, result) {
  check(root, lane);
  const args = ['node_modules/jest/bin/jest.js', '--runInBand', '--no-cache', '--no-watchman',
    '--runTestsByPath', ...tests, '--json', '--outputFile', result];
  const child = spawnSync(process.execPath, args, { cwd: root, timeout: 120000, stdio: 'inherit' });
  if (child.error) throw child.error;
  const report = read(result);
  assert.equal(report.numRuntimeErrorTestSuites, 0);
  const rows = report.testResults.flatMap(item => item.assertionResults).sort((a, b) =>
    a.fullName < b.fullName ? -1 : a.fullName > b.fullName ? 1 : 0);
  assert.equal(sha(JSON.stringify(rows.map(r => r.fullName))), suites);
  const token = rows.filter(row => /token kind|1Color|p color/.test(row.fullName));
  assert.equal(token.length, 13);
  assert(rows.every(r => ['passed', 'failed'].includes(r.status)));
  const failures = rows.filter(r => r.status === 'failed').map(r => r.fullName);
  assert.equal(child.status, failures.length ? 1 : 0);
  check(root, lane);
  return { tokenChecks: token.length, passed: rows.length - failures.length, failures };
}

const [control, upgrade, output] = process.argv.slice(2);
assert(output && !existsSync(output), 'Expected control, upgrade and new receipt path');
assert.notEqual(realpathSync(control), realpathSync(upgrade));
const dir = mkdtempSync(join(tmpdir(), 'isi8-browser-'));
try {
  const attempts = {
    control: run(realpathSync(control), 'control', join(dir, 'control.json')),
    upgrade: run(realpathSync(upgrade), 'upgrade', join(dir, 'upgrade.json'))
  };
  const payload = { revision, lock, inputs, suites, node: process.version, driver: sha(readFileSync(import.meta.filename)),
    claim: 'LAB_SELF_TEST_ONLY', scope: 'Mandala LocalPay frame verification and vault guards', attempts };
  writeFileSync(output, canonical({ payload, sha256: sha(canonical(payload)) }) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(attempts));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
