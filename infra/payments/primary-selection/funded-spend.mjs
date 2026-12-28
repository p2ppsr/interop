// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. No-input synthetic receipt and local noSend child only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { cases, verify, priorPack } from './verify-funded.mjs';
import { digest, hashJson } from '../../../src/json.mjs';

const [destination, tarball, sha, extra] = process.argv.slice(2);
assert.ok(destination && !extra && (tarball ? /^[a-f0-9]{64}$/.test(sha) : !sha),
  'Usage: node funded-spend.mjs OUTPUT.json [TRUSTED_LOCAL_PACK.tgz SHA256]');
const dir = import.meta.dirname;
const name = '@bsv/wallet-toolbox-client';
const read = file => readFileSync(join(dir, file));
const locked = JSON.parse(read('package-lock.json')).packages;
const published = locked['node_modules/' + name];
const profile = !tarball ? 'published' : sha === priorPack ? 'prior' : 'candidate';
let externalRequests = 0;
globalThis.fetch = async () => { externalRequests++; throw new Error('No transport in this fixture'); };

const { PrivateKey, CachedKeyDeriver, P2PKH, Transaction, MerklePath, Spend } = await import('@bsv/sdk');
const payer = new PrivateKey(251), recipient = new PrivateKey(353);
const identity = recipient.toPublicKey().toString();
const paymentRemittance = {
  derivationPrefix: 'AQID', derivationSuffix: 'BAUG', senderIdentityKey: payer.toPublicKey().toString()
};
const key = new CachedKeyDeriver(payer).derivePublicKey([2, '3241645161d8'], 'AQID BAUG', identity);
const receipt = new Transaction();
const amount = 50000, script = new P2PKH().lock(key.toAddress());
receipt.addOutput({ satoshis: amount, lockingScript: script });
const txid = receipt.id('hex');
receipt.merklePath = new MerklePath(100, [[{ offset: 0, hash: txid, txid: true }]]);
const header = [1, ...Array(35).fill(0), ...Buffer.from(txid, 'hex').reverse(), ...Array(12).fill(0)];
const payeeScript = new P2PKH().lock(payer.toAddress()).toHex();

// Check the signed child against the original script, independently of the planner's input.
function validateChild(beef) {
  const tx = Transaction.fromAtomicBEEF(beef);
  assert.equal(tx.inputs.length, 1);
  const [input] = tx.inputs;
  assert.equal(input.sourceTXID ?? input.sourceTransaction?.id('hex'), txid);
  assert.equal(input.sourceOutputIndex, 0);
  assert.equal(tx.outputs[0].satoshis, 1234);
  assert.equal(tx.outputs[0].lockingScript.toHex(), payeeScript);
  assert.ok(new Spend({
    sourceTXID: txid, sourceOutputIndex: 0, sourceSatoshis: amount, lockingScript: script,
    transactionVersion: tx.version, otherInputs: [], inputIndex: 0, unlockingScript: input.unlockingScript,
    outputs: tx.outputs, inputSequence: input.sequence ?? 0xffffffff, lockTime: tx.lockTime
  }).validate());
  return tx.id('hex');
}

async function exercise({ StorageIdb, StorageProvider, WalletStorageManager, Wallet, Services }, variant, repetition) {
  const services = {
    nLockTimeIsFinal: Services.prototype.nLockTimeIsFinal,
    getChainTracker: async () => ({
      isValidRootForHeight: async (hash, height) => height === 100 && hash === txid,
      currentHeight: async () => 301
    }),
    getHeaderForHeight: async height => { assert.equal(height, 100); return header; },
    getHeight: async () => 301
  };
  const db = new StorageIdb(StorageProvider.createStorageBaseOptions('test'));
  const dbName = crypto.randomUUID();
  db.dbName = dbName;
  try {
    await db.migrate('Fixture', '1'.repeat(64));
    await db.makeAvailable();
    const storage = new WalletStorageManager(identity, db);
    await storage.makeAvailable();
    const options = { chain: 'test', storage, keyDeriver: new CachedKeyDeriver(recipient), services };
    if (variant !== 'default') options.actionBatchMode = variant === 'legacy-known' ? 'legacy' : 'auto';
    const wallet = new Wallet(options);
    const result = await wallet.internalizeAction({
      tx: receipt.toAtomicBEEF(), description: 'Synthetic receipt',
      outputs: [{ outputIndex: 0, protocol: 'wallet payment', paymentRemittance }]
    });
    assert.equal(result.accepted, true);
    const outputs = await db.db.getAll('outputs');
    assert.equal(outputs.length, 1);
    const [source] = outputs;
    assert.deepEqual([source.txid, source.vout, source.satoshis, source.spendable], [txid, 0, amount, true]);
    assert.equal(source.scriptOffset, undefined);
    assert.equal(source.scriptLength, undefined);
    assert.deepEqual(Array.from(source.lockingScript), script.toBinary());
    const { userId, basketId, outputId, transactionId } = source;
    const row = { variant, repetition, inlineBytes: source.lockingScript.length, outcome: 'PASS', validatedChildren: 0 };
    if (variant === 'allocate') {
      // Use an unused local reservation id. No action is created for this lower-level probe.
      const selected = await db.allocateChangeInput(userId, basketId, amount, amount, false, transactionId + 1);
      assert.equal(selected.outputId, outputId);
      row.returnedBytes = selected.lockingScript?.length ?? 0;
      if (!row.returnedBytes) row.outcome = 'FAIL';
      else assert.deepEqual(Array.from(selected.lockingScript), script.toBinary());
      row.source = 'reserved';
    } else {
      const action = { noSend: true, randomizeOutputs: false };
      if (variant !== 'default') action.knownTxids = variant === 'auto-unknown' ? [] : [txid];
      let child;
      try {
        child = await wallet.createAction({
          description: 'Exercise local spending',
          outputs: [{ satoshis: 1234, lockingScript: payeeScript, outputDescription: 'Recipient output' }],
          options: action
        });
      } catch (error) {
        if (error.code !== 'WERR_INTERNAL' ||
            error.message !== 'batch planner output ' + txid + '.0 is missing its script') throw error;
        row.outcome = 'FAIL';
        row.error = 'WERR_INTERNAL_MISSING_FUNDING_SCRIPT';
        row.source = 'available';
        const available = await db.findAvailableManagedChangeInputs(userId, basketId, false);
        assert.deepEqual(available.map(item => item.outputId), [outputId]);
      }
      if (child) {
        const childId = validateChild(child.tx);
        assert.equal(wallet.actionBatch.hasWorkspace, variant !== 'legacy-known');
        // Persist the noSend batch locally without requesting broadcast.
        if (wallet.actionBatch.hasWorkspace) await wallet.actionBatch.workspace.commit([], false);
        const outgoing = (await db.db.getAll('transactions')).filter(tx => tx.isOutgoing);
        assert.equal(outgoing.length, 1);
        assert.deepEqual([outgoing[0].txid, outgoing[0].status], [childId, 'nosend']);
        assert.equal((await db.db.get('outputs', outputId)).spentBy, outgoing[0].transactionId);
        row.validatedChildren = 1;
        row.source = 'spent';
      }
    }
    const after = await db.db.get('outputs', outputId);
    assert.deepEqual(Array.from(after.lockingScript), script.toBinary());
    assert.equal(after.spendable, row.source === 'available');
    if (row.source === 'reserved') assert.equal(after.spentBy, transactionId + 1);
    if (row.source === 'available') assert.equal(after.spentBy, undefined);
    assert.equal(await db.db.count('transactions'), 1 + row.validatedChildren);
    return row;
  } finally {
    await db.destroy();
    await deleteDB(dbName);
  }
}
let scratch;
try {
  let entry = name;
  if (tarball) {
    const archive = readFileSync(tarball);
    assert.equal(digest(archive), sha);
    scratch = mkdtempSync(join(dir, 'node_modules/tpnil-'));
    execFileSync('tar', ['-xzf', '-', '--strip-components', '1'], { cwd: scratch, input: archive });
    assert.equal(JSON.parse(readFileSync(join(scratch, 'package.json'))).name, name);
    entry = pathToFileURL(join(scratch, 'out/index.client.mjs')).href;
  }
  const client = await import(entry);
  const attempts = [];
  for (const repetition of [1, 2]) {
    for (const variant of cases) attempts.push(await exercise(client, variant, repetition));
  }
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  for (const attempt of attempts) summary[attempt.outcome]++;
  const report = {
    schema: 'tpnil-funded-spend@1', claim: 'LAB_SELF_TEST_ONLY', profile,
    completed: new Date().toISOString(), node: process.version, platform: process.platform + '-' + process.arch,
    driverSha256: digest(read('funded-spend.mjs')), verifierSha256: digest(read('verify-funded.mjs')),
    lockSha256: digest(read('package-lock.json')),
    client: tarball ? { name, sha256: sha } : { name, version: published.version, integrity: published.integrity },
    sdk: locked['node_modules/@bsv/sdk'].version, externalRequests, summary, attemptsSha256: hashJson(attempts), attempts
  };
  writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(profile, summary);
  verify(report);
} finally {
  if (scratch) rmSync(scratch, { recursive: true });
}
