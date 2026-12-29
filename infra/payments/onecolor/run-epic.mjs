// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { seal, verifyExtra } from './verify-extra.mjs';
import { archives } from './archives.mjs';
import { digest } from '../../../src/json.mjs';

const [destination, epicFlag, file, sha256, ...args] = process.argv.slice(2);
assert.equal(epicFlag, '--epic');
const { pins, externalRequests } = await archives(args);
const { funding } = await import('./epic.mjs');
// EPIC's extra dependencies live in the independent adapter lock.
const base = new URL('../onecolor-wallet/node_modules/', import.meta.url);
const dir = mkdtempSync(new URL('.isi8-', base));
try {
  const input = readFileSync(file);
  assert.equal(digest(input), sha256);
  execFileSync('tar', ['-xzf', '-', '-C', dir, 'package/package.json', 'package/dist'], { input });
  const manifest = JSON.parse(readFileSync(join(dir, 'package/package.json')));
  assert.equal(manifest.name, '@bsv/epic');
  const entry = manifest.exports['./wallet'].import;
  assert.equal(entry, './dist/wallet/index.js');
  pins.push({ name: manifest.name, version: manifest.version, mode: 'archive', sha256 });
  const { walletColorFunding } = await import(pathToFileURL(join(dir, 'package', entry)));
  const trial = async () => ({
    issuance: await funding(walletColorFunding, true), transfer: await funding(walletColorFunding, false)
  });
  const trials = [await trial(), await trial()];
  const receipt = seal('funding', pins, trials, externalRequests());
  const result = verifyExtra(receipt);
  writeFileSync(destination, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(result);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
