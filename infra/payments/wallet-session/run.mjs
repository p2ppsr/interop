// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Loads reviewed local source modules into isolated fixtures.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonical, digest, hashJson } from '../../../src/json.mjs';
import { exercise, registryControls } from './fixture.mjs';

export const sdkSource = '42c3da1d56d0dbdd8889f17014bc44270a83ff9b';
export const providers = {
  desktop: ['9989f268e9db0363287260a824914f2c020c7788', 'src/walletSession.ts'],
  peacock: ['a76c10540f5008909a6373f43c05886146259cc0', 'src/walletSession.ts'],
  mobile: ['098f0e02f1d87b3c9dc47b91a577c73607832a02', 'utils/webview/walletSessions.ts'],
  bsv: ['96c957957bb52d467f8332c03c768c61b994bf9a', 'src/lib/services/walletSessionEffects.ts']
};
export const sourceHashes = {
  desktop: '2cd0625ddd90c1731249064266a47150a5dd01b204fa8a066b5d52eba39b7d35',
  peacock: '2e0d153f074a49ff362bc9b72b9cebc52844cbd681c8df5f0fec082ac041337b',
  mobile: 'e6d62afca2b77039c53c750c724bcf1f98d2d0afe5577c9508c7e7a5fadab223',
  bsv: '2b638a0ed2bb1a46ae4c1e77c8f3bab0c2f990a0caf0461dd026f7daa1fa9c8e'
};
export const mobileProtocol = ['utils/webview/walletBridgeProtocol.ts', 'f16851b59e33ecd64d49a6cbab9133b0f80714e3a0e4ac6c436dbd15fc7f1e4e'];
const profileBytes = readFileSync(new URL('../../../programs/ISI-4/proposals/wallet-session/0.1.0/profile.json', import.meta.url));
export const profile = JSON.parse(profileBytes);
const nodeVersion = readFileSync(new URL('../../../.nvmrc', import.meta.url)).toString().trim();
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args]);
const read = file => readFileSync(new URL(file, import.meta.url));

export function source(repo, revision, file) {
  assert.match(revision, /^[a-f0-9]{40}$/);
  return git(repo, 'show', revision + ':' + file);
}
export function jsInventory(root) {
  const files = {};
  function visit(dir) {
    for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
      const name = dir ? dir + '/' + item.name : item.name;
      if (item.isDirectory()) visit(name);
      else if (item.isFile() && item.name.endsWith('.js')) files[name] = digest(readFileSync(join(root, name)));
    }
  }
  visit('dist/esm');
  return files;
}
export function manifestPins(compiledInventory) {
  return { sdk: { source: sdkSource, compiledInventory }, providers: Object.fromEntries(
    Object.entries(providers).map(([name, [source, file]]) => [name, { source, file, sha256: sourceHashes[name],
      dependencies: name === 'mobile' ? { [mobileProtocol[0]]: mobileProtocol[1] } : {} }])) };
}
export function validateManifest(manifest) {
  assert.ok(manifest && typeof manifest === 'object');
  assert.ok(manifest.sdk && manifest.providers, 'Full SDK and provider pins are required');
  assert.match(manifest.sdk.compiledInventory, /^[a-f0-9]{64}$/);
  const expected = manifestPins(manifest.sdk.compiledInventory);
  assert.equal(manifest.sdk.source, expected.sdk.source, 'Manifest substitutes SDK source');
  assert.deepEqual(Object.keys(manifest.providers).sort(), Object.keys(expected.providers).sort());
  for (const [name, pin] of Object.entries(expected.providers)) {
    const provided = manifest.providers[name];
    assert.equal(provided.source, pin.source);
    assert.equal(provided.file, pin.file);
    assert.equal(provided.sha256, pin.sha256);
    assert.deepEqual(provided.dependencies, pin.dependencies);
  }
  return expected;
}
export function verify(record, manifest) {
  const expectedManifest = validateManifest(manifest);
  assert.equal(record.schema, 'tpnil-wallet-session-source-fixture@1');
  assert.equal(record.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(record.profileSha256, digest(profileBytes));
  assert.deepEqual(record.registryControls, { network: 'REJECTED_AT_RESOLVE', epoch: 'REJECTED_AT_RESOLVE', permissions: 'REJECTED_AT_RESOLVE' });
  assert.equal(record.node, 'v' + nodeVersion);
  assert.equal(record.sdk.source, sdkSource);
  assert.equal(record.sdk.compiledInventory, expectedManifest.sdk.compiledInventory, 'SDK compiled bytes differ from the frozen manifest');
  assert.deepEqual(Object.keys(record.providers).sort(), Object.keys(providers).sort());
  for (const [name, pin] of Object.entries(providers)) {
    const result = record.providers[name];
    assert.equal(result.source, pin[0]); assert.equal(result.file, pin[1]);
    assert.equal(result.sourceSha256, sourceHashes[name]);
    assert.deepEqual(result.programs, ['ISI-4', 'ISI-8']);
    assert.deepEqual(result.dependencies, name === 'mobile' ? { [mobileProtocol[0]]: mobileProtocol[1] } : {});
    assert.equal(result.adapterScope, name === 'mobile' ? 'source admission/resolve with lab permission wrapper' : 'source raw-wallet guard with lab permission wrapper');
    const names = ['send', 'receive', 'return', 'acknowledgment'].flatMap(task => ['control-', 'final-network-read-', 'approval-resume-'].map(prefix => prefix + task));
    names.push('network', 'epoch', 'epoch-roundtrip', 'permissions', 'exact-origin', 'one-credit-after-uncertain-write', 'return-after-credit-profile-change', 'legacy-unsupported', 'ttl-no-renewal', 'ttl-expired-next-invocation', 'ttl-delayed-permission', 'ttl-inflight-result');
    assert.deepEqual(names.sort(), profile.vectors.flatMap(vector => vector.cases).sort());
    assert.deepEqual(result.observations.map(row => row.name).sort(), names.sort());
    for (const row of result.observations) {
      assert.deepEqual(Object.keys(row.calls).sort(), ['A', 'B'], 'Only the two declared fixture wallets may report effects');
      assert.equal(row.outcome, row.name === 'legacy-unsupported' ? 'UNSUPPORTED' : 'PASS');
      assert.deepEqual(row.calls.B, { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 });
      const expected = { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 };
      if (row.name === 'control-send' || row.name === 'exact-origin' || ['ttl-delayed-permission', 'ttl-inflight-result'].includes(row.name)) expected.actions = 1;
      if (row.name === 'control-receive') expected.credits = 1;
      if (row.name === 'control-return') { expected.actions = 1; expected.credits = 1; }
      if (row.name === 'control-acknowledgment') { expected.authorizations = 1; expected.acknowledgments = 1; }
      if (row.name === 'one-credit-after-uncertain-write') { expected.credits = 1; expected.authorizations = 1; expected.acknowledgments = 1; }
      if (row.name === 'return-after-credit-profile-change') expected.credits = 1;
      assert.deepEqual(row.calls.A, expected);
      const trace = [];
      if (expected.credits) trace.push('A:credit');
      if (expected.actions) trace.push('A:action');
      if (expected.authorizations) trace.push('A:auth', 'A:relay-ack');
      assert.deepEqual(row.trace, trace, 'wallet effect trace differs from the independent case expectation');
      if (row.name.startsWith('final-network-read-') || row.name.startsWith('approval-resume-') || ['network', 'epoch', 'epoch-roundtrip', 'permissions', 'ttl-no-renewal'].includes(row.name))
        assert.deepEqual(row.calls.A, { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 });
      if (row.name === 'one-credit-after-uncertain-write') assert.deepEqual(row.calls.A, { actions: 0, credits: 1, authorizations: 1, acknowledgments: 1 });
    }
  }
  assert.deepEqual(record.drivers, Object.fromEntries(['run.mjs', 'fixture.mjs'].map(name => [name, digest(read(name))])));
  return { providers: 4, fixturePass: 92, unsupported: 4 };
}

export async function run(manifest) {
  validateManifest(manifest);
  assert.equal(process.version, 'v' + nodeVersion);
  const sdkRepo = resolve(manifest.sdk.repo), sdkRoot = join(sdkRepo, 'packages/sdk');
  assert.equal(manifest.sdk.source, sdkSource);
  assert.equal(git(sdkRepo, 'rev-parse', 'HEAD').toString().trim(), sdkSource);
  git(sdkRepo, 'diff', '--exit-code', sdkSource, '--', 'packages/sdk/src', 'packages/sdk/package.json');
  const inventory = jsInventory(sdkRoot);
  assert.equal(hashJson(inventory), manifest.sdk.compiledInventory, 'Verify independently built SDK bytes before execution');
  const sdk = await import(pathToFileURL(join(sdkRoot, 'dist/esm/mod.js')).href);
  assert.deepEqual(Object.keys(manifest.providers).sort(), Object.keys(providers).sort());
  const results = {};
  let controls;
  for (const [name, [revision, file]] of Object.entries(providers)) {
    const pin = manifest.providers[name], bytes = source(resolve(pin.repo), revision, file);
    assert.equal(pin.sha256, sourceHashes[name], 'Manifest substitutes provider source');
    assert.equal(digest(bytes), pin.sha256, 'Provider source changed');
    const dependencies = {};
    let protocolURL;
    if (name === 'mobile') {
      const protocol = source(resolve(pin.repo), revision, mobileProtocol[0]);
      assert.equal(digest(protocol), mobileProtocol[1]);
      dependencies[mobileProtocol[0]] = digest(protocol);
      protocolURL = 'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(protocol.toString(), { mode: 'strip' })).toString('base64');
    }
    let js = stripTypeScriptTypes(bytes.toString(), { mode: 'strip' }).replaceAll("'@bsv/sdk'", JSON.stringify(pathToFileURL(join(sdkRoot, 'dist/esm/mod.js')).href));
    if (protocolURL) js = js.replaceAll("'@/utils/webview/walletBridgeProtocol'", JSON.stringify(protocolURL));
    const adapter = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
    assert.equal(typeof adapter[name === 'mobile' ? 'createNativeWalletSessions' : 'guardWalletSessionEffects'], 'function', 'Pinned provider guard export is missing');
    if (name === 'desktop') controls = await registryControls(sdk, adapter);
    results[name] = { dependencies, source: revision, file, sourceSha256: digest(bytes), programs: ['ISI-4', 'ISI-8'],
      adapterScope: name === 'mobile' ? 'source admission/resolve with lab permission wrapper' : 'source raw-wallet guard with lab permission wrapper',
      observations: await exercise(sdk, adapter) };
  }
  const payload = { schema: 'tpnil-wallet-session-source-fixture@1', claim: 'LAB_SELF_TEST_ONLY', profileSha256: digest(profileBytes), node: process.version,
    registryControls: controls, sdk: { source: sdkSource, compiledInventory: hashJson(inventory) }, providers: results,
    drivers: Object.fromEntries(['run.mjs', 'fixture.mjs'].map(name => [name, digest(read(name))])) };
  verify(payload, manifest);
  return payload;
}
if (import.meta.main) {
  if (process.argv[2] === '--verify') {
    assert.equal(process.argv.length, 5, 'Expected --verify MANIFEST.json REPORT.json');
    const manifest = JSON.parse(readFileSync(process.argv[3]));
    console.log(JSON.stringify(verify(JSON.parse(readFileSync(process.argv[4])), manifest)));
    process.exit(0);
  }
  const [manifest, output] = process.argv.slice(2);
  assert.ok(manifest && output && process.argv.length === 4, 'Expected MANIFEST.json NEW_REPORT.json');
  const report = await run(JSON.parse(readFileSync(manifest)));
  writeFileSync(output, canonical(report) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(verify(report, JSON.parse(readFileSync(manifest)))));
}
