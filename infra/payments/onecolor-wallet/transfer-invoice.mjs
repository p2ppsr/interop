// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Check adapter observations independently of any product,
// network service, fee policy or source checkout.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { equal, parseJson } from '../../../src/json.mjs';

const shape = (obj, keys) => assert.deepEqual(Object.keys(obj).sort(), keys.split(' ').sort());
const exact = (a, b) => assert.ok(equal(a, b), 'Unexpected observation');
const point = /^[a-f0-9]{64}\.(0|[1-9][0-9]{0,9})$/;
const integer = n => assert.ok(Number.isSafeInteger(n) && n > 0);

function plan(profile) {
  shape(profile, 'claim sources dependencies supply transfer payment');
  assert.equal(profile.claim, 'LAB_SELF_TEST_ONLY');
  shape(profile.sources, 'left right overlay');
  for (const revision of Object.values(profile.sources)) assert.match(revision, /^[a-f0-9]{40}$/);
  shape(profile.dependencies, 'color epic sdk templates toolbox');
  for (const version of Object.values(profile.dependencies)) assert.match(version, /^\d+\.\d+\.\d+$/);
  const { supply, transfer, payment } = profile;
  [supply, transfer, payment].forEach(integer);
  assert.ok(supply > transfer && transfer > payment);
  return { supply, transfer, payment };
}

function coins(rows, expected) {
  assert.equal(rows.length, expected.length);
  const observed = new Map();
  for (const row of rows) {
    assert.ok(Array.isArray(row) && row.length === 2);
    const [outpoint, amount] = row;
    assert.match(outpoint, point);
    integer(amount);
    assert.ok(!observed.has(outpoint));
    observed.set(outpoint, amount);
  }
  for (const [outpoint, amount] of expected) assert.equal(observed.get(outpoint), amount);
}

// Pin the source identities and amounts independently of the two observations.
// A stage cannot pass from its ending balance alone.
export function verifyTransferInvoice(profile, rows) {
  const { supply, transfer, payment } = plan(profile);
  assert.deepEqual(rows.map(row => row.issuer), ['left', 'right']);
  const used = new Set();
  const actions = new Set(rows.flatMap(r => [r.deploy, r.send, r.marker, r.pay]));
  return rows.map(row => {
    shape(row, 'claim sources dependencies issuer deploy send pay marker initial split final reopened transferImports spentReceipt paymentPosts invoice paymentInputs history live');
    assert.equal(row.claim, profile.claim);
    exact(row.sources, profile.sources);
    exact(row.dependencies, profile.dependencies);
    const { deploy, send, pay, marker } = row;
    for (const txid of [deploy, send, pay, marker]) {
      assert.match(txid, /^[a-f0-9]{64}$/);
      assert.ok(!used.has(txid), 'Reused transaction');
      used.add(txid);
    }
    const issued = [deploy + '.0', supply];
    const received = [send + '.0', transfer];
    const retained = [send + '.1', supply - transfer];
    const paid = [pay + '.0', payment];
    const returned = [pay + '.1', transfer - payment];
    coins(row.history, [issued, received, retained, paid, returned]);
    coins(row.live, [retained, paid, returned]);
    assert.ok(Array.isArray(row.paymentInputs));
    const inputs = new Set(row.paymentInputs);
    assert.equal(inputs.size, row.paymentInputs.length);
    assert.ok(inputs.has(marker + '.0') && inputs.has(received[0]));
    for (const p of inputs) {
      assert.match(p, point);
      assert.ok(Number(p.slice(65)) <= 0xffffffff);
      const id = p.slice(0, 64);
      assert.ok(!actions.has(id) || id === send || id === marker, 'Unrelated action input');
      if (id !== send && id !== marker) {
        assert.ok(!used.has(p), 'Reused fee input');
        used.add(p);
      }
      if (id === send || id === marker) assert.equal(p, id + '.0');
    }
    exact(row.initial, [supply, 0]);
    exact(row.split, [retained[1], transfer]);
    exact(row.final, [retained[1] + payment, returned[1]]);
    exact(row.reopened, row.final);
    exact(row.invoice, { imports: 1, settlements: 1, stage: 'credited' });
    assert.equal(row.transferImports, 1);
    assert.equal(row.paymentPosts, 1);
    assert.ok(['recognized', 'unresolved'].includes(row.spentReceipt));
    return { issuer: row.issuer, spentReceipt: row.spentReceipt,
      verdict: row.spentReceipt === 'recognized' ? 'PASS' : 'FAIL' };
  });
}

if (import.meta.main) {
  const [profile, evidence] = process.argv.slice(2);
  assert.ok(profile && evidence, 'Expected a pinned profile and a paired observation array');
  const results = verifyTransferInvoice(parseJson(readFileSync(profile)), parseJson(readFileSync(evidence)));
  console.log(JSON.stringify({ claim: 'LAB_SELF_TEST_ONLY', results }));
  if (results.some(result => result.verdict !== 'PASS')) process.exitCode = 1;
}
