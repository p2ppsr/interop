// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Each lane runs in a clean process with its own module registry.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, equal, parseJson } from '../../../src/json.mjs';
import { client, color, epic, pins, topics } from './release-pins.mjs';
import { verify } from './verify.mjs';
import { verifyExtra } from './verify-extra.mjs';
import { verify as verifyRestart } from './restart/verify.mjs';
import { verify as verifyFees } from './fees/verify.mjs';

const checkExtra = receipt => verifyExtra(receipt, { currentOnly: true });
const matrix = {
  component: { expected: [topics, client, color, ...pins.slice(3)], check: verify },
  profiles: { expected: pins, lane: 'profiles', check: checkExtra },
  funding: { expected: [...pins, epic], lane: 'funding', check: checkExtra },
  restart: { expected: pins, check: verifyRestart },
  fees: { expected: pins, check: receipt => verifyFees(receipt, [client.sha256, color.sha256]) }
};

export function checkRelease(read) {
  const outcomes = {};
  for (const [name, { expected, lane, check }] of Object.entries(matrix)) {
    const receipt = read(name);
    assert.ok(equal(receipt.payload.pins, expected), 'Unexpected archive set for ' + name);
    if (lane) assert.equal(receipt.payload.lane, lane);
    outcomes[name] = check(receipt);
  }
  return outcomes;
}

function run(directory, output) {
  const archive = pin => {
    const file = join(directory, pin.name.slice(1).replace('/', '-') + '-' + pin.version + '.tgz');
    assert.equal(digest(readFileSync(file)), pin.sha256, pin.name);
    return [file, pin.sha256];
  };
  const wallet = archive(client), module = archive(color), overlay = archive(topics), invoice = archive(epic);
  const inputs = ['--toolbox', ...wallet, '--color', ...module, '--tarball', ...overlay];
  // Refuse to overwrite or mix attempts. Preserve incomplete output on a driver error.
  mkdirSync(output);
  function execute(name, driver, ...args) {
    execFileSync(process.execPath, [join(import.meta.dirname, driver), join(output, name + '.json'), ...args],
      { stdio: 'inherit' });
  }
  execute('component', 'run.mjs', ...inputs);
  execute('profiles', 'run-extra.mjs', ...inputs);
  execute('funding', 'run-epic.mjs', '--epic', ...invoice, ...inputs);
  execute('restart', 'restart/run.mjs', directory, '--current');
  execute('fees', 'fees/run.mjs', directory, ...wallet, ...module);
}

if (import.meta.main) {
  const [directory, output, ...extra] = process.argv.slice(2);
  assert.ok(directory && output && !extra.length, 'Expected ARCHIVE_DIRECTORY|--verify OUTPUT_DIRECTORY');
  if (directory !== '--verify') run(directory, output);
  const outcomes = checkRelease(name => parseJson(readFileSync(join(output, name + '.json'))));
  console.log(JSON.stringify({ scope: 'LAB_SELF_TEST_ONLY', outcomes }));
}
