// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. An advertisement has a valid signature but the synthetic
// transaction has no funding inputs. The fixture refuses every extra proposal.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, parseJson } from '../../../../src/json.mjs';
import { baseline, cases, seal, verify } from './verify.mjs';

const [output, pack, sha, ...extra] = process.argv.slice(2);
assert.ok(output && Boolean(pack) === Boolean(sha) && !extra.length,
  'Usage: node run.mjs OUTPUT.json [REVIEWED_MESSAGE_BOX_CLIENT.tgz SHA256]');
const modules = join(import.meta.dirname, 'node_modules');
const manifest = path => parseJson(readFileSync(join(path, 'package.json')));
const lock = parseJson(readFileSync(join(import.meta.dirname, 'package-lock.json'))).packages;
for (const name of ['@bsv/sdk', baseline.name]) {
  const installed = manifest(join(modules, name));
  assert.equal(installed.name, name);
  assert.equal(installed.version, lock['node_modules/' + name].version);
}
let network = 0;
globalThis.fetch = async () => { network++; throw Error('No network in this fixture'); };
const { LockingScript, PrivateKey, ProtoWallet, TopicBroadcaster, Transaction } = await import('@bsv/sdk');
const host = 'https://receiver.example';
const basket = 'overlay advertisements';

async function exercise(Client, scenario) {
  const wallet = new ProtoWallet(PrivateKey.fromRandom());
  const { publicKey } = await wallet.getPublicKey({ identityKey: true });
  const inventory = [], directory = [];
  const row = { scenario, proposals: [], posts: [], switched: 0, outcomes: [], discovered: 0 };
  const { fault, proof } = scenario;
  let creates = 0, submissions = 0, original;

  function open(walletClient = wallet) {
    const client = new Client({ walletClient, messageBoxHost: 'https://sender.example' });
    client.lookupResolver.query = async ({ service, query }) => {
      assert.equal(service, 'ls_messagebox');
      assert.equal(query.identityKey, publicKey);
      return { type: 'output-list', outputs: [...directory] };
    };
    return client;
  }
  wallet.listOutputs = async ({ basket: name, offset = 0, include }) => {
    assert.equal(name, basket);
    const outputs = inventory.slice(offset).map(({ lockingScript, ...coin }) =>
      include === 'locking scripts' ? { ...coin, lockingScript } : coin);
    const result = { totalOutputs: inventory.length, outputs };
    if (include === 'entire transactions' && outputs.length && proof !== 'missing') {
      const source = Transaction.fromAtomicBEEF(original.toAtomicBEEF());
      if (proof === 'mismatched') {
        source.lockTime++;
        assert.notEqual(source.id('hex'), original.id('hex'));
      }
      result.BEEF = source.toBEEF();
    }
    return result;
  };
  wallet.createAction = async ({ outputs }) => {
    if (++creates > 1) throw Error('Second funding request refused');
    const [{ basket: name, lockingScript, satoshis }] = outputs;
    assert.equal(name, basket);
    assert.equal(satoshis, 1);
    original = new Transaction();
    original.addOutput({ lockingScript: LockingScript.fromHex(lockingScript), satoshis });
    inventory.push({ outpoint: original.id('hex') + '.0', spendable: true, lockingScript, satoshis });
    if (fault === 'wallet') throw Error('Wallet response lost');
    return { tx: original.toAtomicBEEF(), txid: original.id('hex') };
  };
  const broadcast = TopicBroadcaster.prototype.broadcast;
  TopicBroadcaster.prototype.broadcast = async tx => {
    submissions++;
    if (tx.toHex() !== original.toHex()) row.switched++;
    if (fault === 'overlay' && submissions === 1) throw Error('Overlay response lost');
    return { status: 'success', txid: tx.id('hex'), message: 'Accepted' };
  };
  async function attempt(client, url = host) {
    let outcome;
    try {
      const response = await client.anointHost(url);
      outcome = response?.txid === original.id('hex') ? 'original' : 'different';
    } catch {
      outcome = 'pending';
    }
    row.outcomes.push(outcome);
    row.proposals.push(creates);
    row.posts.push(submissions);
  }
  try {
    const first = open();
    await attempt(first);
    assert.equal(creates, 1);
    assert.ok(original);
    // A second, independently identifiable advertisement is already indexed.
    // It must not cause an unresolved original to be silently treated as done.
    if (proof === 'mixed') {
      const older = Transaction.fromAtomicBEEF(original.toAtomicBEEF());
      older.lockTime++;
      assert.notEqual(older.id('hex'), original.id('hex'));
      inventory.unshift({ ...inventory[0], outpoint: older.id('hex') + '.0' });
      directory.push({ beef: older.toBEEF(), outputIndex: 0 });
    }
    await attempt(first, host + '/');
    await attempt(open());
    if (proof === 'mixed') {
      inventory.shift();
      directory.shift();
    }
    directory.push({ beef: original.toBEEF(), outputIndex: 0 });
    const independent = open(new ProtoWallet(PrivateKey.fromRandom()));
    const ads = await independent.queryAdvertisements(publicKey);
    assert.deepEqual(ads.map(ad => [ad.host, ad.txid, ad.outputIndex]), [[host, original.id('hex'), 0]]);
    row.discovered = ads.length;
    await attempt(open());
    return row;
  } finally {
    TopicBroadcaster.prototype.broadcast = broadcast;
  }
}

let scratch;
try {
  let client = baseline, entry = client.name;
  if (pack) {
    const archive = readFileSync(pack);
    assert.equal(digest(archive), sha);
    scratch = mkdtempSync(join(modules, '.publication-'));
    execFileSync('tar', ['-xzf', '-', '-C', scratch, 'package/package.json', 'package/dist'], { input: archive });
    const dir = join(scratch, 'package');
    const { name, version } = manifest(dir);
    assert.equal(name, baseline.name);
    client = { name, version, sha256: sha };
    entry = pathToFileURL(join(dir, 'dist/mod.js')).href;
  }
  const { MessageBoxClient } = await import(entry);
  const attempts = [];
  for (const scenario of cases) attempts.push(await exercise(MessageBoxClient, scenario));
  const report = seal(client, attempts, network);
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(verify(report, sha));
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}
