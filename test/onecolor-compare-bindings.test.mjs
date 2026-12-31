// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. No archive installation or wallet operations.
import assert from 'node:assert/strict';
import test from 'node:test';
import { canonical, hashJson, parseJson } from '../src/json.mjs';
import { checkPackage, pins, project, receipt, verify } from '../infra/payments/onecolor-wallet/compare-bindings.mjs';

const sdkHash = 'a'.repeat(64);
const toolboxHash = 'b'.repeat(64);
const candidate = pins('4.5.0', sdkHash, '3.2.0', toolboxHash);
const row = () => ({ claim: 'LAB_SELF_TEST_ONLY', received: [71, 29], returned: [80, 20] });
const example = () => ({ control: [row(), row()], candidate: [row(), row()] });

test('only the two named archives replace entries in the disposable lock', () => {
  const control = project();
  const next = project(candidate);
  const baseline = control.lock.packages;
  const projected = next.lock.packages;
  assert.deepEqual(Object.keys(projected), Object.keys(baseline));
  const changed = Object.keys(baseline).filter(k => canonical(baseline[k]) !== canonical(projected[k]));
  assert.deepEqual(changed, ['', 'node_modules/@bsv/sdk', 'node_modules/@bsv/wallet-toolbox-client']);
  for (const [key, pin] of Object.entries(candidate)) {
    const path = 'node_modules/' + pin.name;
    const resolved = 'file:' + key + '.tgz';
    assert.equal(next.manifest.dependencies[pin.name], resolved);
    assert.equal(projected[''].dependencies[pin.name], resolved);
    assert.equal(projected[path].version, pin.version);
    assert.equal(projected[path].resolved, resolved);
    assert.equal(projected[path].integrity, 'sha256-' + Buffer.from(pin.sha256, 'hex').toString('base64'));
  }
  assert.equal(control.manifest.dependencies['@bsv/sdk'], '4.4.0');
  assert.equal(control.manifest.dependencies['@bsv/wallet-toolbox-client'], '3.1.0');
  assert.deepEqual(project(), control);
});

test('archive identity, version and dependency drift stop preparation', () => {
  assert.throws(() => pins('latest', sdkHash, '3.2.0', toolboxHash));
  assert.throws(() => pins('4.5.0', sdkHash, '3.2.0', sdkHash));
  assert.throws(() => pins('4.5.0', sdkHash, '3.2.0', 'bad'));
  const expected = project().lock.packages['node_modules/@bsv/wallet-toolbox-client'];
  const { name, version } = candidate.toolbox;
  const actual = { ...expected, name, version };
  checkPackage(actual, candidate.toolbox, expected);
  for (const change of [{ name: '@bsv/sdk' }, { version: '3.1.0' }, { dependencies: {} },
    { peerDependencies: {} }, { optionalDependencies: { added: '1' } }, { bundledDependencies: ['idb'] }]) {
    assert.throws(() => checkPackage({ ...actual, ...change }, candidate.toolbox, expected));
  }
});

test('replay recomputes each balance result and keeps a failed repetition', () => {
  const trials = example();
  trials.candidate[1].returned = [71, 29];
  const record = parseJson(canonical(receipt(candidate, trials)));
  assert.deepEqual(verify(record, candidate), { control: ['PASS', 'PASS'], candidate: ['PASS', 'FAIL'] });
  record.payload.lanes[1].attempts[1].verdict = 'PASS';
  record.sha256 = hashJson(record.payload);
  assert.throws(() => verify(record, candidate));
});

test('a new digest cannot substitute inputs, drivers, order or missing observations', () => {
  const record = receipt(candidate, example());
  assert.throws(() => verify(record, pins('4.5.1', sdkHash, '3.2.0', toolboxHash)));
  assert.throws(() => verify(record, pins('4.5.0', sdkHash, '3.2.0', 'c'.repeat(64))));
  for (const change of [
    p => { p.drivers['bindings.mjs'] = sdkHash; },
    p => { p.lanes[0].lock = p.lanes[1].lock; },
    p => { p.lanes[1].packages[0].version = '4.4.0'; },
    p => p.lanes.reverse(),
    p => p.lanes[1].attempts.pop(),
    p => { p.lanes[1].attempts[0].row.received = [29, 71]; },
    p => { p.lanes[0].attempts[0].row.returned = [0, -1]; }
  ]) {
    const edited = structuredClone(record);
    change(edited.payload);
    edited.sha256 = hashJson(edited.payload);
    assert.throws(() => verify(edited, candidate));
  }
});
