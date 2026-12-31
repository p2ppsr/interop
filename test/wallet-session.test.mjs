// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { providers, mobileProtocol, sdkSource, verify } from '../infra/payments/wallet-session/run.mjs';
import { digest } from '../src/json.mjs';

// Independent expected effect sequences, not output collected from the driver.
const effects = {
  'control-send': ['A:action'], 'control-receive': ['A:credit'],
  'control-return': ['A:credit', 'A:action'], 'control-acknowledgment': ['A:auth', 'A:relay-ack'],
  'final-network-read-send': [], 'final-network-read-receive': [], 'final-network-read-return': [], 'final-network-read-acknowledgment': [],
  'approval-resume-send': [], 'approval-resume-receive': [], 'approval-resume-return': [], 'approval-resume-acknowledgment': [],
  network: [], 'epoch-roundtrip': [], permissions: [], 'exact-origin': ['A:action'],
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
    sdk: { source: sdkSource, compiledInventory: inventory }, providers: {},
    drivers: Object.fromEntries(['run.mjs', 'fixture.mjs'].map(name => [name, digest(readFileSync(new URL('../infra/payments/wallet-session/' + name, import.meta.url)))])) };
  for (const [name, [source, file]] of Object.entries(providers)) {
    record.providers[name] = { source, file, sourceSha256: hashes[name], dependencies: name === 'mobile' ? { [mobileProtocol[0]]: mobileProtocol[1] } : {}, programs: ['ISI-4', 'ISI-8'],
      adapterScope: name === 'mobile' ? 'source admission/resolve with lab permission wrapper' : 'source raw-wallet guard with lab permission wrapper',
      observations: Object.entries(effects).map(([name, trace]) => ({ name, trace,
        outcome: name === 'legacy-unsupported' ? 'UNSUPPORTED' : 'PASS',
        calls: { A: { actions: trace.filter(x => x === 'A:action').length, credits: trace.filter(x => x === 'A:credit').length,
          authorizations: trace.filter(x => x === 'A:auth').length, acknowledgments: trace.filter(x => x === 'A:relay-ack').length },
        B: { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 } } })) };
  }
  return record;
}

test('source fixtures retain 88 checks and four unsupported legacy capabilities separately', () => {
  assert.deepEqual(verify(sample(), inventory), { providers: 4, fixturePass: 88, unsupported: 4 });
});

test('missing cases, wrong-profile authorization, double credit and retry side effects reject', () => {
  for (const mutate of [
    r => r.providers.desktop.observations.pop(),
    r => { r.providers.peacock.observations.find(x => x.name === 'approval-resume-acknowledgment').calls.B.authorizations++; },
    r => { r.providers.mobile.observations.find(x => x.name === 'one-credit-after-uncertain-write').calls.A.credits++; },
    r => { r.providers.bsv.observations.find(x => x.name === 'return-after-credit-profile-change').calls.A.actions++; },
    r => { r.providers.desktop.observations.find(x => x.name === 'legacy-unsupported').outcome = 'PASS'; },
    r => { r.providers.mobile.observations.find(x => x.name === 'final-network-read-send').trace.push('B:auth'); },
    r => { r.providers.bsv.observations.find(x => x.name === 'control-return').trace.reverse(); }
  ]) {
    const record = sample(); mutate(record); assert.throws(() => verify(record, inventory));
  }
});

test('rehashed source and runtime substitutions cannot become matching fixture evidence', () => {
  for (const mutate of [
    r => { r.sdk.compiledInventory = '34'.repeat(32); },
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
    const record = sample(); mutate(record); assert.throws(() => verify(record, inventory));
  }
  assert.throws(() => verify(sample(), undefined));
});
