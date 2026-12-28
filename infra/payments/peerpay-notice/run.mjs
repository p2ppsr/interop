// SPDX-License-Identifier: Apache-2.0
// Execute trusted, operator-built artifacts only. No implicit service discovery.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, hashJson } from '../../../src/json.mjs';
import { summarize, verifyObservation } from './matrix.mjs';

const [repo, binary, destination, tarball, sha, extra] = process.argv.slice(2);
assert.ok(repo && binary && destination && !extra &&
  (tarball ? /^[a-f0-9]{64}$/.test(sha) : !sha),
  'Usage: node run.mjs TS_CHECKOUT RUST_BINARY OUTPUT.json [LOCAL_PACK.tgz SHA256]');
const dir = import.meta.dirname;
const read = file => readFileSync(join(dir, file));
const locked = JSON.parse(read('package-lock.json')).packages;
const name = '@bsv/message-box-client';
const published = locked['node_modules/' + name];
const profile = tarball ? 'candidate' : 'published';
const driver = Object.fromEntries(['prepare.sh', 'Cargo.lock', 'peerpay.rs', 'package.json', 'package-lock.json',
  'run.mjs', 'exercise.mjs', 'fixture.mjs', 'relay.mjs', 'matrix.mjs'].map(file => [file, digest(read(file))]));

// Install before any SDK imports so SimplifiedFetchTransport captures the guard.
const nativeFetch = globalThis.fetch;
globalThis.fetch = function (url, options) {
  const target = new URL(url instanceof Request ? url.url : url);
  assert.ok(target.protocol === 'http:' && target.hostname === '127.0.0.1' && target.port,
    'Only ephemeral loopback hosts are permitted');
  return nativeFetch(url, { ...options, redirect: 'error' });
};
const { exercise } = await import('./exercise.mjs');
const { idValidator, stack } = await import('./relay.mjs');
const validate = await idValidator(repo);
let scratch;
try {
  let entry = name;
  if (tarball) {
    const archive = readFileSync(resolve(tarball));
    assert.equal(digest(archive), sha, 'Local artifact changed');
    scratch = mkdtempSync(join(dir, 'node_modules/tpnil-'));
    execFileSync('tar', ['-xzf', '-', '--strip-components', '1'], { cwd: scratch, input: archive });
    const manifest = JSON.parse(readFileSync(join(scratch, 'package.json')));
    assert.equal(manifest.name, name);
    entry = pathToFileURL(join(scratch, 'dist/mod.js')).href;
  }
  const product = await import(entry);
  const attempts = [];
  for (const repetition of [1, 2]) attempts.push(...await exercise(product, resolve(binary), validate, repetition));
  const observation = {
    schema: 'tpnil-peerpay-notice@1', claim: 'LAB_SELF_TEST_ONLY',
    profile, completed: new Date().toISOString(), node: process.version,
    platform: process.platform + '-' + process.arch,
    sdk: locked['node_modules/@bsv/sdk'].version, serverIdGate: stack,
    handcash: '673c531717245c6e1b78a3f1bfcd883ca11c9f4c',
    probeSha256: digest(readFileSync(binary)), driverSha256: hashJson(driver), driver,
    client: tarball ? { name, sha256: sha } : { name, version: published.version, integrity: published.integrity },
    ...summarize(attempts)
  };
  writeFileSync(destination, JSON.stringify(observation, null, 2) + '\n', { flag: 'wx' });
  console.log(profile, observation.summary);
  // Evidence is durable before any change-detection assertion.
  verifyObservation(observation);
} finally {
  if (scratch) rmSync(scratch, { recursive: true });
}
