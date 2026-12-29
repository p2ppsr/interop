// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { canonical } from '../../../src/json.mjs';
import { load } from './source.mjs';
import { cases, freeze, record, verify } from './verify.mjs';

const [left, right, output, layer] = process.argv.slice(2);
if (!output) throw Error('Expected left source, right source and a new receipt path');
if (layer) {
  // Isolate ESM resolution and application storage across dependency versions.
  assert(['upgrade', 'control'].includes(layer));
  globalThis.fetch = () => { throw Error('No external service in this fixture'); };
  const { replay } = await import('./invoice.mjs');
  const { issueTransfer, person } = await import('./transfer.mjs');
  const m = await load('left', left, layer === 'upgrade');
  const b = await load('right', right, layer === 'upgrade');
  const observations = [
    (await issueTransfer(person(m), person(b), 100, 29)).facts,
    (await issueTransfer(person(b), person(m), 12, 5)).facts,
    await issueTransfer(person(m), person(b), 100, 29, true),
    await replay(m, b, 'after'),
    await replay(m, b, 'before')
  ];
  console.log(canonical(observations.map((evidence, index) => ({ id: cases[index], evidence }))));
} else {
  assert(!existsSync(output), 'Keep prior receipts. Choose a new output path.');
  const frozen = canonical(freeze());
  const observations = {};
  for (const branch of ['control', 'upgrade']) {
    const data = execFileSync(process.execPath, [import.meta.filename, left, right, output, branch]);
    observations[branch] = JSON.parse(data);
  }
  assert.equal(canonical(freeze()), frozen);
  const receipt = record(observations);
  const results = verify(receipt);
  writeFileSync(output, canonical(receipt) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ claim: receipt.claim, attempts: results }));
}
