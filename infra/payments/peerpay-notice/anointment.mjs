// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Capture the client's own signed output before funding.
// Hand a synthetic transaction containing that output to a different wallet.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, hashJson } from '../../../src/json.mjs';

const [file, pack, extra] = process.argv.slice(2);
assert.ok(file && !extra, 'Usage: node anointment.mjs OUTPUT.json [TRUSTED_LOCAL_PACK.tgz]');
const dir = import.meta.dirname;
const read = path => readFileSync(join(dir, path));
const reference = JSON.parse(read('observations/2026-12-22/' + (pack ? 'single-attempt' : 'published') + '.json'));
let externalRequests = 0;
globalThis.fetch = async () => { externalRequests++; throw new Error('No network in this fixture'); };
const { LockingScript, Transaction, PrivateKey, ProtoWallet, PushDrop, Utils } = await import('@bsv/sdk');
const host = 'https://receiver.example';
const protocol = [1, 'messagebox advertisement'];

async function exercise(Client, repetition) {
  const owner = new ProtoWallet(new PrivateKey(710 + repetition));
  const sender = new ProtoWallet(new PrivateKey(810 + repetition));
  const { publicKey: identity } = await owner.getPublicKey({ identityKey: true });
  let outputs = [], basket = [], offsets = [], unavailable = false;
  const requests = [];
  // Rebuild the client for each use. A previous client cannot supply a cached answer.
  function open(walletClient) {
    const client = new Client({ walletClient, messageBoxHost: 'https://sender.example' });
    client.lookupResolver.query = async ({ service, query }) => {
      assert.equal(service, 'ls_messagebox');
      assert.equal(query.identityKey, identity);
      if (unavailable) throw new Error('No lookup result');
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
  basket = [{ outpoint: 'cd'.repeat(32) + '.1', spendable: true, satoshis: 1 },
    { outpoint: valid.txid + '.0', spendable: true, satoshis: 1 }];
  offsets = [];
  const repeat = await open(owner).anointHost(host + '/').catch(() => undefined);
  const repeated = requests.length - 1;
  const beforeOutage = requests.length;
  const pages = offsets;
  offsets = [];
  unavailable = true;
  await assert.rejects(open(owner).anointHost(host));
  const outage = requests.length - beforeOutage;
  const reused = repeat?.txid === valid.txid;
  const outcome = reused && repeated === 0 && outage === 0 ? 'PASS' : 'FAIL';
  return { repetition, wrongSignerRejected: true, verifiedRoutes: routes.length,
    pages, reused, repeatFundingRequests: repeated, outageFundingRequests: outage, outcome };
}
let scratch;
try {
  let entry = reference.client.name;
  if (pack) {
    const bytes = readFileSync(pack);
    assert.equal(digest(bytes), reference.client.sha256);
    scratch = mkdtempSync(join(dir, 'node_modules/selection-'));
    execFileSync('tar', ['-xzf', '-', '--strip-components', '1'], { cwd: scratch, input: bytes });
    entry = pathToFileURL(join(scratch, 'dist/mod.js')).href;
  } else {
    assert.equal(JSON.parse(read('node_modules/' + entry + '/package.json')).version, reference.client.version);
    assert.equal(JSON.parse(read('package-lock.json')).packages['node_modules/' + entry].integrity, reference.client.integrity);
  }
  const { MessageBoxClient } = await import(entry);
  const attempts = [];
  for (const repetition of [1, 2]) attempts.push(await exercise(MessageBoxClient, repetition));
  const report = { claim: 'LAB_SELF_TEST_ONLY', client: reference.client, completed: new Date().toISOString(),
    driver: digest(read('anointment.mjs')), externalRequests, attempts, attemptsSha256: hashJson(attempts) };
  writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(attempts);
  assert.equal(externalRequests, 0);
  for (const row of attempts) {
    assert.equal(row.outcome, pack ? 'PASS' : 'FAIL');
    assert.equal(row.reused, Boolean(pack));
    assert.deepEqual(row.pages, pack ? [0, 1] : [0]);
    assert.equal(row.repeatFundingRequests, pack ? 0 : 1);
    assert.equal(row.outageFundingRequests, pack ? 0 : 1);
  }
} finally {
  if (scratch) rmSync(scratch, { recursive: true });
}
