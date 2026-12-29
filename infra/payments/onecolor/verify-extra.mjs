// SPDX-License-Identifier: Apache-2.0
// Unscored component observations. Recompute expected facts without loading
// any wallet or archive. A failed control remains a valid negative record.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digest, hashJson, parseJson } from '../../../src/json.mjs';
import { harness, published } from './verify.mjs';

const files = {
  profiles: ['run-extra.mjs', 'profiles.mjs', 'appendix-a141a.json'],
  funding: ['run-epic.mjs', 'epic.mjs', '../onecolor-wallet/package-lock.json']
};
const hex = /^[0-9a-f]{64}$/;
function fingerprint(lane) {
  const names = ['archives.mjs', 'verify-extra.mjs', ...files[lane]];
  const driver = names.map(path => [path, digest(readFileSync(new URL(path, import.meta.url)))]);
  return hashJson({ component: harness(), driver });
}

const profile = {
  pending: 100, settled: 0, change: 71, after: 0, kept: 71, broadcast: 0,
  refused: ['UnsupportedProfileError', 'UnsupportedProfileError', 'ProfileParamsError'],
  admits: 1, outgoing: '29', approvals: 1, replayWrites: 0
};
const signature = {
  enabled: '~J', guarded: '~I', scopes: [65, 67, 193, 195], broadcast: 0,
  balance: 0, anchors: 1, requests: 5, approvals: 1
};
function assess(lane, trials) {
  assert.equal(trials.length, 2);
  const ids = new Set();
  const checkId = id => {
    assert.match(id, hex);
    assert.ok(!ids.has(id), 'duplicate trial or transaction identity');
    ids.add(id);
  };
  const summary = { PASS: 0, FAIL: 0 };
  for (const trial of trials) {
    const checks = lane === 'funding' ? ['issuance', 'transfer'] : ['profile', 'signature'];
    const keys = lane === 'funding' ? checks : ['appendix', ...checks];
    assert.deepEqual(Object.keys(trial).sort(), keys);
    if (lane === 'profiles') assert.deepEqual(trial.appendix, ['C', 'D', 'L', 'M', 'N', 'U', 'V', 'X']);
    for (const name of checks) {
      const { txid, child, ...facts } = trial[name];
      checkId(txid);
      if (name === 'profile' || name === 'signature') {
        assert.deepEqual(facts, name === 'profile' ? profile : signature);
      } else {
        const start = { balance: 100, encrypted: true };
        if (facts.reason !== undefined) {
          assert.equal(child, undefined);
          assert.ok(facts.reason === 'HOST_COULD_NOT_READ_CUSTODY' ||
            (name === 'issuance' && facts.reason === 'ADMITTED_ISSUANCE_NOT_SELECTED'));
          assert.deepEqual(facts, { ...start, reason: facts.reason });
          summary.FAIL++;
          continue;
        }
        assert.deepEqual(facts, { ...start, outputs: [35, 65], checks: ['external', 'host', 'spent'] });
      }
      checkId(child);
      summary.PASS++;
    }
  }
  return summary;
}

export function seal(lane, pins, trials, externalRequests) {
  assert.ok(['funding', 'profiles'].includes(lane));
  assert.equal(externalRequests, 0);
  const names = ['wallet-toolbox-client', 'color-permission-module', 'overlay-topics', 'sdk', 'templates'];
  if (lane === 'funding') names.push('epic');
  assert.equal(pins.length, names.length);
  for (const [i, pkg] of names.entries()) {
    const name = '@bsv/' + pkg;
    const pin = pins[i];
    if (['sdk', 'templates'].includes(pkg)) {
      assert.deepEqual(pin, published(name));
      continue;
    }
    assert.match(pin.sha256, hex);
    assert.match(pin.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(pin, { name, version: pin.version, sha256: pin.sha256, mode: 'archive' });
  }
  const payload = {
    program: 'ISI-8/0.1.0', scope: 'LAB_SELF_TEST_ONLY', lane,
    harness: fingerprint(lane), pins, externalRequests, trials, summary: assess(lane, trials)
  };
  return { payload, sha256: hashJson(payload) };
}

// Frozen harness IDs at 7d6c773 and ae18a32, before the wallet lock changes.
// Recompute all observations with the same oracle for each generation.
const previous = {
  funding: [
    'f29d0140908ec5c6c42bdeb396e3b057d80490b8af33f0f9500d8e585b71e2c3',
    '9dd640ba504c993b88136fcfca06b2ca894cd4c9b24a31933621ec20c125ab7c'
  ],
  profiles: [
    '7332a88ee98d5f295518e7dfefb2766fc1c4da459fc13810871bb133655ae858',
    'd6dee8cc6916cebf337f60bcaa98758246d46d08058474b7cfb71e9a9f8dcce2'
  ]
};

export function verifyExtra(receipt, { currentOnly = false } = {}) {
  const data = structuredClone(receipt);
  const { lane, pins, trials, externalRequests } = data.payload;
  const expected = seal(lane, pins, trials, externalRequests);
  if (!currentOnly && previous[lane].includes(data.payload.harness)) {
    expected.payload.harness = data.payload.harness;
    expected.sha256 = hashJson(expected.payload);
  }
  assert.deepEqual(data, expected);
  return data.payload.summary;
}

if (import.meta.main) console.log(verifyExtra(parseJson(readFileSync(process.argv[2]))));
