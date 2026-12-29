// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. No external chain, broadcast, customers or app endpoints.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { hashJson } from '../../../src/json.mjs';
import { evaluate, harness, published, verify } from './verify.mjs';
import { packed } from './packages.mjs';

const args = process.argv.slice(2);
const destination = args.shift();
assert.ok(destination, 'run.mjs OUTPUT.json (--repo REPO [--prior] | --tarball TARBALL SHA256) [--toolbox TARBALL SHA256] [--color TARBALL SHA256]');
const options = new Map();
while (args.length) {
  const flag = args.shift();
  assert.ok(['--repo', '--prior', '--tarball', '--toolbox', '--color'].includes(flag) && !options.has(flag));
  options.set(flag, flag === '--prior' ? true : flag === '--repo' ? args.shift() : [args.shift(), args.shift()]);
}
assert.notEqual(options.has('--repo'), options.has('--tarball'));
assert.ok(!options.has('--prior') || options.has('--repo'));
let externalRequests = 0;
globalThis.fetch = async () => { externalRequests++; throw new Error('External requests disabled'); };
const pins = [];
const registry = name => {
  const expected = published(name);
  const path = new URL('node_modules/' + name + '/package.json', import.meta.url);
  const manifest = JSON.parse(readFileSync(path));
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, expected.version);
  return expected;
};
for (const [flag, name] of [['--toolbox', '@bsv/wallet-toolbox-client'], ['--color', '@bsv/color-permission-module']]) {
  if (!options.has(flag)) {
    pins.push(registry(name));
    continue;
  }
  const { url, pin } = await packed(name, ...options.get(flag));
  pins.push(pin);
  registerHooks({ resolve(specifier, context, next) {
    return specifier === name ? { url, shortCircuit: true } : next(specifier, context);
  } });
}
const { loadCandidate, priorCommit, priorHash, commit, sourceHash } = await import('./provider.mjs');
let api;
if (options.has('--repo')) {
  const prior = options.has('--prior');
  api = await loadCandidate(options.get('--repo'), prior);
  pins.unshift({ name: '@bsv/overlay-topics', mode: 'source', revision: prior ? priorCommit : commit,
    sha256: prior ? priorHash : sourceHash });
} else {
  const loaded = await packed('@bsv/overlay-topics', ...options.get('--tarball'));
  pins.unshift(loaded.pin);
  api = loaded.api;
}
for (const fn of ['readColorQuestion', 'answerColor', 'admitColor']) assert.equal(typeof api[fn], 'function');
for (const name of ['@bsv/sdk', '@bsv/templates']) pins.push(registry(name));
const { transitions, legacyBoundary, splitTopics, metadata } = await import('./accounting.mjs');
const { lifecycle, unavailable, authority } = await import('./lifecycle.mjs');
const { proven, spentCredit } = await import('./settlement.mjs');
const runs = [];
const summary = { PASS: 0, FAIL: 0, BLOCKED: 0 };
for (let i = 0; i < 2; i++) {
  const dir = mkdtempSync(join(tmpdir(), 'isi8-'));
  try {
    const facts = {
      ...await lifecycle(api, undefined, dir),
      transitions: transitions(api), legacy: legacyBoundary(api), split: await splitTopics(api),
      unavailable: await unavailable(api, undefined, dir), metadata: metadata(), authority: await authority(api),
      proven: await proven(api), spentCredit: await spentCredit(api)
    };
    const rows = evaluate(facts);
    runs.push({ facts, rows });
    for (const { outcome } of rows) summary[outcome]++;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const payload = { program: 'ISI-8/0.1.0', scope: 'LAB_SELF_TEST_ONLY', harness: harness(), pins,
  node: process.version, externalRequests, runs, summary };
const receipt = { payload, sha256: hashJson(payload) };
verify(receipt);
writeFileSync(destination, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(summary);
