// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. One inactive listing versus one unresolved local advertisement.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { digest, hashJson } from '../../../src/json.mjs';

const [file] = process.argv.slice(2);
const read = name => readFileSync(new URL(name, import.meta.url));
const { version, integrity } = JSON.parse(read('package-lock.json')).packages['node_modules/@bsv/message-box-client'];
const client = { name: '@bsv/message-box-client', sha256: Buffer.from(integrity.slice('sha256-'.length), 'base64').toString('hex') };
let externalRequests = 0;
globalThis.fetch = async () => { externalRequests++; throw new Error('No network in this fixture'); };
const { LockingScript, Transaction, PrivateKey, ProtoWallet, PushDrop, Utils } = await import('@bsv/sdk');
const host = 'https://receiver.example';
const protocol = [1, 'messagebox advertisement'];

async function exercise(Client, repetition, ambiguous) {
  const owner = new ProtoWallet(new PrivateKey(710 + repetition));
  const sender = new ProtoWallet(new PrivateKey(810 + repetition));
  const { publicKey: identity } = await owner.getPublicKey({ identityKey: true });
  let outputs = [], basket = [], offsets = [], unavailable = false, outageLookups = 0;
  const requests = [];
  // Rebuild the client for each use. A previous client cannot supply a cached answer.
  function open(walletClient) {
    const client = new Client({ walletClient, messageBoxHost: 'https://sender.example' });
    client.lookupResolver.query = async ({ service, query }) => {
      assert.equal(service, 'ls_messagebox');
      assert.equal(query.identityKey, identity);
      if (unavailable) {
        outageLookups++;
        throw new Error('No lookup result');
      }
      return { type: 'output-list', outputs };
    };
    return client;
  }
  owner.listOutputs = async ({ basket: name, offset = 0 }) => {
    assert.equal(name, 'overlay advertisements');
    offsets.push(offset);
    return { totalOutputs: basket.length, outputs: basket.slice(offset, offset + 1) };
  };
  owner.createAction = async action => {
    requests.push(action);
    throw new Error('Fixture stops before funding');
  };
  await assert.rejects(open(owner).anointHost(host));
  assert.equal(requests.length, 1);
  const [ad] = requests[0].outputs;
  assert.equal(ad.basket, 'overlay advertisements');
  assert.equal(ad.satoshis, 1);
  function listing(lockingScript) {
    const tx = new Transaction();
    tx.addOutput({ lockingScript, satoshis: 1 });
    return { txid: tx.id('hex'), item: { beef: Array.from(tx.toBEEF()), outputIndex: 0 } };
  }
  const valid = listing(LockingScript.fromHex(ad.lockingScript));
  const other = listing(await new PushDrop(sender).lock(
    [Utils.toArray(identity, 'hex'), Utils.toArray('https://other.example', 'utf8')], protocol, '1', 'anyone', true));
  outputs = [other.item];
  assert.deepEqual(await open(sender).queryAdvertisements(identity), []);
  outputs.push(valid.item);
  const routes = await open(sender).queryAdvertisements(identity);
  assert.deepEqual(routes.map(row => [row.host, row.txid]), [[host, valid.txid]]);
  basket = [{ outpoint: 'cd'.repeat(32) + '.1', spendable: ambiguous, satoshis: 1 },
    { outpoint: valid.txid + '.0', spendable: true, satoshis: 1 }];
  offsets = [];
  let decision;
  try {
    const result = await open(owner).anointHost(host + '/');
    decision = result.txid === valid.txid ? 'reused' : 'different';
  } catch (err) {
    decision = err.message === 'Could not confirm the original Message Box advertisement. Check its status before trying again.'
      ? 'unresolved' : 'unexpected-error';
  }
  const pages = offsets;
  offsets = [];
  const repeated = requests.length - 1;
  unavailable = true;
  const refused = await open(owner).anointHost(host).then(() => false,
    error => error.message === 'Cannot verify existing Message Box advertisements. Try again later.');
  const outage = requests.length - 1 - repeated;
  const ok = decision === (ambiguous ? 'unresolved' : 'reused') && refused && outageLookups === 1 && repeated === 0 && outage === 0;
  return { repetition, ambiguous, wrongSignerRejected: true, verifiedRoutes: routes.length, pages,
    decision, refused, outageLookups, repeatFundingRequests: repeated, outageFundingRequests: outage, outcome: ok ? 'PASS' : 'FAIL' };
}

const { MessageBoxClient } = await import('@bsv/message-box-client');
const attempts = [];
for (const repetition of [1, 2]) {
  for (const ambiguous of [false, true]) attempts.push(await exercise(MessageBoxClient, repetition, ambiguous));
}
const report = { claim: 'LAB_SELF_TEST_ONLY', schema: 'tpnil-advertisement-reuse@1', client, version,
  driver: digest(read('advertisement.mjs')), lockSha256: digest(read('package-lock.json')), externalRequests, attempts, attemptsSha256: hashJson(attempts) };
writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
