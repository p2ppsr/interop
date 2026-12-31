// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { providers, mobileProtocol, sdkSource, manifestPins, verify } from '../infra/payments/wallet-session/run.mjs';
import { digest } from '../src/json.mjs';

// Independent expected effect sequences, not output collected from the driver.
const effects = {
  'control-send': ['A:action'], 'control-receive': ['A:credit'],
  'control-return': ['A:credit', 'A:action'], 'control-acknowledgment': ['A:auth', 'A:relay-ack'],
  'final-network-read-send': [], 'final-network-read-receive': [], 'final-network-read-return': [], 'final-network-read-acknowledgment': [],
  'approval-resume-send': [], 'approval-resume-receive': [], 'approval-resume-return': [], 'approval-resume-acknowledgment': [],
  network: [], epoch: [], 'epoch-roundtrip': [], permissions: [], 'exact-origin': ['A:action'],
  'one-credit-after-uncertain-write': ['A:credit', 'A:auth', 'A:relay-ack'],
  'return-after-credit-profile-change': ['A:credit'], 'legacy-unsupported': [],
  'ttl-no-renewal': [], 'ttl-expired-next-invocation': [], 'ttl-delayed-permission': ['A:action'], 'ttl-inflight-result': ['A:action']
};
const hashes = {
  desktop: '2cd0625ddd90c1731249064266a47150a5dd01b204fa8a066b5d52eba39b7d35',
  peacock: '2e0d153f074a49ff362bc9b72b9cebc52844cbd681c8df5f0fec082ac041337b',
  mobile: 'e6d62afca2b77039c53c750c724bcf1f98d2d0afe5577c9508c7e7a5fadab223',
  bsv: '2b638a0ed2bb1a46ae4c1e77c8f3bab0c2f990a0caf0461dd026f7daa1fa9c8e'
};
const inventory = '12'.repeat(32);
function sample() {
  const record = { schema: 'tpnil-wallet-session-source-fixture@1', claim: 'LAB_SELF_TEST_ONLY', profileSha256: digest(readFileSync(new URL('../programs/ISI-4/proposals/wallet-session/0.1.0/profile.json', import.meta.url))),
    node: 'v' + readFileSync(new URL('../.nvmrc', import.meta.url)).toString().trim(),
    registryControls: { network: 'REJECTED_AT_RESOLVE', epoch: 'REJECTED_AT_RESOLVE', permissions: 'REJECTED_AT_RESOLVE' }, sdk: { source: sdkSource, compiledInventory: inventory }, providers: {},
    drivers: Object.fromEntries(['run.mjs', 'fixture.mjs'].map(name => [name, digest(readFileSync(new URL('../infra/payments/wallet-session/' + name, import.meta.url)))])) };
  for (const [name, [source, file]] of Object.entries(providers)) {
    record.providers[name] = { source, file, sourceSha256: hashes[name], dependencies: name === 'mobile' ? { [mobileProtocol[0]]: mobileProtocol[1] } : {}, programs: ['ISI-4', 'ISI-8'],
      adapterScope: name === 'mobile' ? 'source admission/resolve with lab permission wrapper' : 'source raw-wallet guard with lab permission wrapper',
      observations: Object.entries(effects).map(([name, trace]) => ({ name, trace: [...trace],
        outcome: name === 'legacy-unsupported' ? 'UNSUPPORTED' : 'PASS',
        calls: { A: { actions: trace.filter(x => x === 'A:action').length, credits: trace.filter(x => x === 'A:credit').length,
          authorizations: trace.filter(x => x === 'A:auth').length, acknowledgments: trace.filter(x => x === 'A:relay-ack').length },
        B: { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 } } })) };
  }
  return record;
}

test('source fixtures retain 92 checks and four unsupported legacy capabilities separately', () => {
  assert.deepEqual(verify(sample(), manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
});

test('each provider and sample owns independent trace arrays', () => {
  const first = sample(), second = sample();
  const target = first.providers.desktop.observations.find(row => row.name === 'control-return');
  target.trace.push('B:auth');
  assert.deepEqual(first.providers.mobile.observations.find(row => row.name === 'control-return').trace, ['A:credit', 'A:action']);
  assert.deepEqual(second.providers.desktop.observations.find(row => row.name === 'control-return').trace, ['A:credit', 'A:action']);
  assert.deepEqual(verify(second, manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
  assert.deepEqual(verify(sample(), manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
});

test('missing cases, wrong-profile authorization, double credit and retry side effects reject', () => {
  for (const mutate of [
    r => r.providers.desktop.observations.pop(),
    r => { r.providers.peacock.observations.find(x => x.name === 'approval-resume-acknowledgment').calls.B.authorizations++; },
    r => { r.providers.mobile.observations.find(x => x.name === 'one-credit-after-uncertain-write').calls.A.credits++; },
    r => { r.providers.bsv.observations.find(x => x.name === 'return-after-credit-profile-change').calls.A.actions++; },
    r => { r.providers.desktop.observations.find(x => x.name === 'legacy-unsupported').outcome = 'PASS'; },
    r => { r.providers.mobile.observations.find(x => x.name === 'final-network-read-send').trace.push('B:auth'); },
    r => { r.providers.bsv.observations.find(x => x.name === 'control-return').trace.reverse(); },
    r => { r.providers.desktop.observations[0].calls.C = { credits: 1 }; },
    r => { delete r.providers.mobile.observations[0].calls.B; },
    r => { r.providers.peacock.observations[0].calls.A.extra = 0; }
  ]) {
    const record = sample();
    assert.deepEqual(verify(record, manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
    mutate(record); assert.throws(() => verify(record, manifestPins(inventory)));
    assert.deepEqual(verify(sample(), manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
  }
});

test('rehashed source and runtime substitutions cannot become matching fixture evidence', () => {
  for (const mutate of [
    r => { r.sdk.compiledInventory = '34'.repeat(32); },
    r => { r.registryControls.network = 'PASS'; },
    r => { r.profileSha256 = 'aa'.repeat(32); },
    r => { r.sdk.source = '56'.repeat(20); },
    r => { r.providers.mobile.sourceSha256 = '78'.repeat(32); },
    r => { r.providers.desktop.source = '90'.repeat(20); },
    r => { r.providers.peacock.adapterScope = 'native-qualified'; },
    r => { r.providers.mobile.dependencies = {}; },
    r => { r.node = 'v24.0.0'; },
    r => { r.drivers['fixture.mjs'] = 'ab'.repeat(32); },
    r => { r.claim = 'EXPERIMENTAL_CONFORMANCE_RESULT'; }
  ]) {
    const record = sample();
    assert.deepEqual(verify(record, manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
    mutate(record); assert.throws(() => verify(record, manifestPins(inventory)));
    assert.deepEqual(verify(sample(), manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
  }
  assert.throws(() => verify(sample(), undefined));
});

test('offline replay requires all semantic pins and ignores machine paths', () => {
  const baseline = manifestPins(inventory);
  assert.deepEqual(verify(sample(), baseline), { providers: 4, fixturePass: 92, unsupported: 4 });
  baseline.sdk.repo = '/a/different/machine/stack';
  for (const pin of Object.values(baseline.providers)) pin.repo = '/unavailable/provider/path';
  assert.deepEqual(verify(sample(), baseline), { providers: 4, fixturePass: 92, unsupported: 4 });
  for (const mutate of [
    m => { delete m.providers; },
    m => { delete m.providers.mobile; },
    m => { m.providers.extra = {}; },
    m => { delete m.sdk.source; },
    m => { m.sdk.source = '11'.repeat(20); },
    m => { m.providers.desktop.source = '22'.repeat(20); },
    m => { m.providers.peacock.sha256 = '33'.repeat(32); },
    m => { m.providers.mobile.file = 'another/file.ts'; },
    m => { m.providers.mobile.dependencies = {}; }
  ]) {
    const manifest = manifestPins(inventory), record = sample();
    assert.deepEqual(verify(record, manifest), { providers: 4, fixturePass: 92, unsupported: 4 });
    mutate(manifest); assert.throws(() => verify(record, manifest));
    assert.deepEqual(verify(sample(), manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
  }
  for (const [name, field, value] of [['desktop', 'source', '44'.repeat(20)], ['mobile', 'sha256', '55'.repeat(32)]]) {
    const manifest = manifestPins(inventory), record = sample();
    assert.deepEqual(verify(record, manifest), { providers: 4, fixturePass: 92, unsupported: 4 });
    manifest.providers[name][field] = value;
    record.providers[name][field === 'sha256' ? 'sourceSha256' : field] = value;
    assert.throws(() => verify(record, manifest));
    assert.deepEqual(verify(sample(), manifestPins(inventory)), { providers: 4, fixturePass: 92, unsupported: 4 });
  }
});

test('the --verify entry point rejects omitted and substituted manifests and extra wallets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-session-verifier-'));
  try {
    const manifestFile = join(dir, 'manifest.json'), reportFile = join(dir, 'report.json');
    const invoke = (record, manifest) => {
      writeFileSync(manifestFile, JSON.stringify(manifest)); writeFileSync(reportFile, JSON.stringify(record));
      return spawnSync(process.execPath, [new URL('../infra/payments/wallet-session/run.mjs', import.meta.url).pathname,
        '--verify', manifestFile, reportFile], { encoding: 'utf8' });
    };
    for (const mutate of [
      (r, m) => { delete m.providers; },
      (r, m) => { m.sdk.source = '77'.repeat(20); r.sdk.source = m.sdk.source; },
      (r, m) => { m.providers.mobile.sha256 = '88'.repeat(32); r.providers.mobile.sourceSha256 = m.providers.mobile.sha256; },
      r => { r.providers.desktop.observations[0].calls.C = { credits: 1 }; }
    ]) {
      const record = sample(), manifest = manifestPins(inventory);
      assert.equal(invoke(record, manifest).status, 0, 'fresh CLI baseline must pass');
      mutate(record, manifest);
      assert.notEqual(invoke(record, manifest).status, 0, 'altered CLI evidence must reject');
      assert.equal(invoke(sample(), manifestPins(inventory)).status, 0, 'later CLI baseline must stay clean');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
