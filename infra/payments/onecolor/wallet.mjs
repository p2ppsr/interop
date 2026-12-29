// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Synthetic single-leaf roots and a recording-only chain.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import 'fake-indexeddb/auto';
import { CachedKeyDeriver, Hash, MerklePath, P2PKH, PrivateKey, Transaction, Utils, WalletClient, WalletWireProcessor, WalletWireTransceiver } from '@bsv/sdk';
import * as published from '@bsv/wallet-toolbox-client';
import { ColorPermissionModule, ColorPlan, ISSUE, COLOR_KEY_ID, assetBasket, assetTag, colorProtocolID } from '@bsv/color-permission-module';
import { OneColor } from '@bsv/templates';

const app = 'lab.example';
const nonce = () => randomBytes(16).toString('base64');

export async function host(provider, roots, api = published, store) {
  const { StorageIdb, StorageProvider, WalletStorageManager, Wallet, Services, WalletPermissionsManager } = api;
  const root = PrivateKey.fromRandom();
  const identity = root.toPublicKey().toString();
  const payer = PrivateKey.fromRandom();
  const paymentRemittance = {
    derivationPrefix: nonce(), derivationSuffix: nonce(), senderIdentityKey: payer.toPublicKey().toString()
  };
  const key = new CachedKeyDeriver(payer).derivePublicKey([2, '3241645161d8'],
    paymentRemittance.derivationPrefix + ' ' + paymentRemittance.derivationSuffix, identity);
  const funding = new Transaction();
  funding.addOutput({ satoshis: 50000, lockingScript: new P2PKH().lock(key.toAddress()) });
  const height = 100 + roots.size;
  const txid = funding.id('hex');
  funding.merklePath = new MerklePath(height, [[{ offset: 0, hash: txid, txid: true }]]);
  roots.set(txid, funding);
  const recorded = [];
  const services = {
    nLockTimeIsFinal: Services.prototype.nLockTimeIsFinal,
    getChainTracker: async () => ({
      isValidRootForHeight: async (hash, h) => roots.get(hash)?.merklePath?.blockHeight === h,
      currentHeight: async () => 301
    }),
    getHeaderForHeight: async h => {
      const row = [...roots.entries()].find(([, tx]) => tx.merklePath.blockHeight === h);
      assert.ok(row);
      return [1, ...Array(35).fill(0), ...Buffer.from(row[0], 'hex').reverse(), ...Array(12).fill(0)];
    },
    getHeight: async () => 301,
    postBeef: async (_beef, ids) => {
      recorded.push(...ids);
      return [{ name: 'local', status: 'success', txidResults: ids.map(txid => ({ txid, status: 'success' })) }];
    }
  };
  const db = new StorageIdb(StorageProvider.createStorageBaseOptions('test'));
  db.dbName = randomUUID();
  await db.migrate('Fixture', PrivateKey.fromRandom().toPublicKey().toString());
  await db.makeAvailable();
  const storage = new WalletStorageManager(identity, db);
  await storage.makeAvailable();
  const wallet = new Wallet({ chain: 'test', storage, keyDeriver: new CachedKeyDeriver(root), services });
  await wallet.internalizeAction({
    tx: funding.toAtomicBEEF(), description: 'Local receipt',
    outputs: [{ outputIndex: 0, protocol: 'wallet payment', paymentRemittance }]
  });
  const prompts = [];
  const subject = { identity, recorded, prompts, wallet, db, approved: true, close: () => storage.destroy() };
  const open = () => new ColorPermissionModule({ wallet, provider, store, requestTokenAccess: async (originator, message) => {
    assert.equal(originator, app);
    prompts.push(JSON.parse(message).type);
    return subject.approved;
  } });
  const color = open();
  const manager = new WalletPermissionsManager(wallet, 'admin.example', {
    permissionModules: { color }, seekSpendingPermissions: false, encryptWalletMetadata: true
  });
  const wire = new WalletClient(new WalletWireTransceiver(new WalletWireProcessor(manager)), app);
  const balance = async (assetId, authority = false) => {
    const args = { basket: 'p color balance ' + assetTag(assetId) + (authority ? ' authority' : '') };
    const direct = await manager.listOutputs(args, app);
    const encoded = await wire.listOutputs(args);
    assert.equal(encoded.totalOutputs, direct.totalOutputs);
    assert.deepEqual(encoded.outputs, []);
    assert.equal(encoded.BEEF, undefined);
    assert.deepEqual(direct.outputs, []);
    return direct.totalOutputs;
  };
  const receive = (tx, remittance, role = 'value') => manager.internalizeAction({
    tx: tx.toAtomicBEEF(), description: 'Receive lab tokens',
    outputs: [{ outputIndex: 0, protocol: 'basket insertion', insertionRemittance: {
      basket: assetBasket(remittance.assetId, role), customInstructions: JSON.stringify(remittance)
    } }]
  }, app);
  const send = async (target, assetId = ISSUE, amount = 100n) => {
    const issue = assetId === ISSUE;
    const custody = { assetId, derivationPrefix: nonce(), derivationSuffix: nonce(), senderIdentityKey: identity };
    const { publicKey } = await wallet.getPublicKey({
      protocolID: colorProtocolID(assetId, custody.derivationPrefix, custody.derivationSuffix),
      keyID: COLOR_KEY_ID, counterparty: target.identity, forSelf: issue
    });
    const lock = new OneColor().lock(issue ? null : assetId, amount, Hash.hash160(Utils.toArray(publicKey, 'hex')));
    const result = await manager.createAction({
      description: issue ? 'Issue lab tokens' : 'Send lab tokens',
      labels: ColorPlan.toLabels({
        version: 1, assets: [assetId], ownedOutputs: issue ? [{ outputIndex: 0, ...custody }] : [],
        operations: [{ assetId, operation: issue ? (amount ? 'deploy-fixed' : 'deploy-authority') : (amount ? 'transfer' : 'authority-transfer') }],
        inputPositions: [], changePositions: [], sighashTypes: []
      }),
      outputs: [{ lockingScript: lock.toHex(), satoshis: 7, outputDescription: 'Token output' }],
      options: { randomizeOutputs: false }
    }, app);
    const tx = Transaction.fromAtomicBEEF(result.tx);
    assert.equal(tx.outputs[0].lockingScript.toHex(), lock.toHex());
    return { tx, remittance: { version: 1, ...custody } };
  };
  return Object.assign(subject, { color, reopen: open, manager, wire, send, receive, balance });
}

// Keep the capability while issuing value, then destroy that specific value
// output and end the capability. Both actions require independent consent.
export async function mintAndRetire(subject, assetId) {
  const labels = (ops, ownedOutputs = []) => ColorPlan.toLabels({
    version: 1, assets: [assetId], ownedOutputs, operations: ops.map(operation => ({ assetId, operation })),
    inputPositions: [], changePositions: [], sighashTypes: []
  });
  const owned = [];
  const outputs = [];
  for (const [outputIndex, amount] of [12n, 0n].entries()) {
    const custody = { outputIndex, assetId, derivationPrefix: nonce(), derivationSuffix: nonce(),
      senderIdentityKey: subject.identity };
    const { publicKey } = await subject.wallet.getPublicKey({
      protocolID: colorProtocolID(assetId, custody.derivationPrefix, custody.derivationSuffix),
      keyID: COLOR_KEY_ID, counterparty: subject.identity, forSelf: true
    });
    const lock = new OneColor().lock(assetId, amount, Hash.hash160(Utils.toArray(publicKey, 'hex')));
    owned.push(custody);
    outputs.push({ lockingScript: lock.toHex(), satoshis: 7, outputDescription: 'Retained token' });
  }
  const options = { randomizeOutputs: false };
  const minted = await subject.manager.createAction({
    description: 'Mint twelve units', outputs, options, labels: labels(['mint', 'authority-transfer'], owned)
  }, app);
  const source = Transaction.fromAtomicBEEF(minted.tx);
  const balances = () => Promise.all([subject.balance(assetId), subject.balance(assetId, true)]);
  const afterMint = await balances();
  const data = [{ lockingScript: '006a', satoshis: 1, outputDescription: 'Retirement' }];
  await subject.manager.createAction({
    description: 'Burn twelve units', outputs: data, options, labels: labels(['burn']),
    inputs: [{ outpoint: source.id('hex') + '.0', unlockingScriptLength: 108, inputDescription: 'Burned units' }],
    inputBEEF: source.toBEEF()
  }, app);
  const afterBurn = await balances();
  await subject.manager.createAction({
    description: 'End authority', outputs: data, options, labels: labels(['authority-end'])
  }, app);
  return { afterMint, afterBurn, afterEnd: await balances() };
}
