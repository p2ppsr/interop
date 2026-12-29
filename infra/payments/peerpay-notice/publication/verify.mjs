// SPDX-License-Identifier: Apache-2.0
// Offline verifier. No application, wallet, signing key or network required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digest, equal, hashJson, parseJson } from '../../../../src/json.mjs';

const read = file => readFileSync(new URL(file, import.meta.url));
const lock = parseJson(read('package-lock.json')).packages;
function pin(name) {
  const { version, integrity } = lock['node_modules/' + name];
  return { name, version, integrity };
}
export const baseline = pin('@bsv/message-box-client');
export const cases = [];
for (const repeat of [1, 2]) {
  for (const fault of ['overlay', 'wallet']) {
    for (const proof of ['full', 'missing', 'mismatched', 'mixed']) cases.push({ repeat, fault, proof });
  }
}

export function seal(client, attempts, network) {
  const files = ['package-lock.json', 'run.mjs', 'verify.mjs'];
  const harness = hashJson(files.map(file => [file, digest(read(file))]));
  const source = client.sha256 ? 'provisional-archive' : 'published-control';
  const payload = { claim: 'LAB_SELF_TEST_ONLY', source, harness, client, sdk: pin('@bsv/sdk'), attempts, network };
  return { payload, sha256: hashJson(payload) };
}

export function verify(report, archive) {
  const { client, attempts } = report.payload;
  if (archive !== undefined) {
    assert.match(archive, /^[a-f0-9]{64}$/);
    assert.match(client.version, /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/);
    assert.ok(equal(client, { name: baseline.name, version: client.version, sha256: archive }));
  } else assert.ok(equal(client, baseline));
  assert.ok(equal(report, seal(client, attempts, 0)), 'Unexpected dependencies, network or driver');
  assert.equal(attempts.length, cases.length);
  const result = { PASS: 0, FAIL: 0 };
  attempts.forEach((row, index) => {
    const { repeat, fault, proof } = cases[index];
    assert.ok(equal(row.scenario, { repeat, fault, proof }));
    // A complete, matching proof permits one original-only publication per
    // explicit retry. It cannot establish that the route is discoverable.
    const first = fault === 'overlay' ? 1 : 0;
    const retry = proof === 'full' ? 1 : 0;
    const posts = [first, first + retry, first + 2 * retry, first + 2 * retry];
    const expected = {
      scenario: row.scenario, proposals: [1, 1, 1, 1], posts, switched: 0,
      outcomes: ['pending', 'pending', 'pending', 'original'], discovered: 1
    };
    result[equal(row, expected) ? 'PASS' : 'FAIL']++;
  });
  return result;
}
if (import.meta.main) {
  const [path, archive, ...extra] = process.argv.slice(2);
  assert.ok(path && !extra.length);
  console.log(verify(parseJson(readFileSync(path)), archive));
}
