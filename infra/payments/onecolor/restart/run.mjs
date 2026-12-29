// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Pin every archive before loading any of them.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, equal } from '../../../../src/json.mjs';
import { archives } from '../archives.mjs';
import { pins as prior, seal, verify } from './verify.mjs';
import { pins as current } from '../release-pins.mjs';

const [destination, directory, mode, ...extra] = process.argv.slice(2);
assert.ok(destination && directory && !extra.length && [undefined, '--current'].includes(mode),
  'Expected OUTPUT.json DIRECTORY_OF_RELEASE_TARBALLS [--current]');
const pins = mode === '--current' ? current : prior;
const flags = ['--toolbox', '--color', '--tarball'];
const args = flags.flatMap((flag, index) => {
  const { name, version, sha256 } = pins[index];
  const path = join(directory, name.slice(1).replace('/', '-') + '-' + version + '.tgz');
  assert.equal(digest(readFileSync(path)), sha256);
  return [flag, path, sha256];
});
const loaded = await archives(args);
assert.ok(equal(loaded.pins, pins));
const { exercise } = await import('./exercise.mjs');
const trials = [];
for (let i = 0; i < 2; i++) {
  const cases = [];
  for (const fault of ['missingParent', 'lostReply']) {
    const dir = mkdtempSync(join(tmpdir(), 'isi8-restart-'));
    try {
      cases.push(await exercise(dir, fault));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  trials.push(cases);
}
const receipt = seal(trials, loaded.externalRequests(), loaded.pins);
writeFileSync(destination, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(verify(receipt));
