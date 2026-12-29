// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Run reviewed archives with synthetic funding.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../../../../src/json.mjs';
import { archives } from '../archives.mjs';
import { pins, seal, verify } from './verify.mjs';

const [destination, directory, ...candidate] = process.argv.slice(2);
assert.ok(destination && directory && [0, 4].includes(candidate.length),
  'Expected OUTPUT.json RELEASE_DIRECTORY [TOOLBOX_FILE SHA256 CPM_FILE SHA256]');
const args = ['--toolbox', '--color', '--tarball'].flatMap((flag, i) => {
  const { name, version, sha256 } = pins[i];
  const file = candidate[i * 2] ?? join(directory, name.slice(1).replace('/', '-') + '-' + version + '.tgz');
  const sha = candidate[i * 2 + 1] ?? sha256;
  assert.equal(digest(readFileSync(file)), sha);
  return [flag, file, sha];
});
const loaded = await archives(args);
const { exercise } = await import('./exercise.mjs');
const trials = [];
for (let i = 0; i < 2; i++) {
  const cases = [];
  for (const fault of ['fees', 'concurrent', 'ambiguous', 'lostSignable']) cases.push(await exercise(fault));
  trials.push(cases);
}
const receipt = seal(trials, loaded.externalRequests(), loaded.pins);
writeFileSync(destination, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(verify(receipt, candidate.filter((_, i) => i % 2 === 1)));
