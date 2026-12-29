// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Exercise the public module through the wallet manager.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { CachedKeyDeriver, LockingScript, MerklePath, P2PKH, PrivateKey, Transaction, UnlockingScript, Utils } from '@bsv/sdk';
import * as api from '@bsv/overlay-topics';
import { WalletPermissionsManager } from '@bsv/wallet-toolbox-client';
import {
  ColorPermissionModule, ColorPlan, COLOR_KEY_ID, ProfileParamsError, assetBasket, assetTag,
  colorProtocolID, colorTopic, readAnyTokenOutput, readProfiledTokenOutput
} from '@bsv/color-permission-module';
import { encodeStrictCbor, OneColor } from '@bsv/templates';
import examples from './appendix-a141a.json' with { type: 'json' };
import { host } from './wallet.mjs';
import { Provider, validate } from './provider.mjs';

const app = 'lab.example';
const expiry = 'p nosend expiry seconds 30';
const profile = 'urn:example:color:lab';
const nonce = () => randomBytes(16).toString('base64');

// A.141a literal scripts from the catalog's pinned BRC revision. They are
// reader examples, not a claim to have authenticated the fixture chain.
function appendix() {
  const revision = 'urn:example:color:revision';
  const requirements = { U: { unknown: 1 }, V: { revision: 2 }, C: { revision: 1 },
    X: { revision: 1, unknown: 1 }, N: { 'no-overlay': 1 } };
  for (const [name, example] of Object.entries(examples)) {
    const point = { txid: example.txid, vout: 0 };
    const lock = LockingScript.fromHex(example.lockingScript);
    const inspect = () => readAnyTokenOutput(lock, point, readProfiledTokenOutput);
    if (name === 'M') {
      assert.throws(inspect, { name: 'ProfileParamsError' });
      assert.throws(() => readAnyTokenOutput(lock, point), /malformed/);
      continue;
    }
    const token = inspect();
    assert.equal(token.assetId, example.txid + '_0');
    assert.equal(token.amount, 9n);
    if (!requirements[name]) {
      assert.equal(readAnyTokenOutput(lock, point).encoding, name === 'L' ? 'brc161' : 'brc162');
      continue;
    }
    assert.throws(() => readAnyTokenOutput(lock, point), { name: 'UnsupportedProfileError' });
    const req = token.attributes.req.value;
    const expected = Object.entries(requirements[name]);
    assert.equal(req.size, expected.length);
    for (const [id, version] of expected) {
      assert.deepEqual(req.get('urn:example:color:' + id), { version, params: null });
    }
    if (['C', 'X'].includes(name)) assert.equal(token.attributes.ext.value.get(revision).revision, 0n);
  }
  return Object.keys(examples).sort();
}

function register(wallet, provider, handler, storage = new Map()) {
  const prompts = [];
  const subject = { prompts, allow: true, enabled: true, writes: 0 };
  const color = new ColorPermissionModule({
    wallet, provider, store: {
      get: async k => storage.get(k), set: async (k, v) => { subject.writes++; storage.set(k, v); },
      delete: async k => { storage.delete(k); }, keys: async prefix => [...storage.keys()].filter(k => k.startsWith(prefix))
    }, profiles: handler ? { [handler.id]: handler } : {},
    requestTokenAccess: async (domain, msg) => {
      assert.equal(domain, app);
      prompts.push(JSON.parse(msg));
      return subject.allow;
    }
  });
  const guarded = new Proxy(color, {
    get(target, prop) {
      if (prop === 'capabilities' && !subject.enabled) return {};
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
  const manager = new WalletPermissionsManager(wallet, 'admin.example', {
    // Isolate color consent from unrelated spending and generic label prompts.
    permissionModules: { color: guarded }, seekSpendingPermissions: false,
    seekPermissionWhenApplyingActionLabels: false, encryptWalletMetadata: true
  });
  return Object.assign(subject, { color, manager });
}

// A foreign issuer builds the required-profile deploy. Public CPM deliberately
// does not build deployments with requirements itself.
async function issue(db, roots, receiver) {
  const key = PrivateKey.fromRandom();
  const senderIdentityKey = key.toPublicKey().toString();
  const funding = new Transaction();
  funding.addOutput({ lockingScript: new P2PKH().lock(key.toAddress()), satoshis: 50000 });
  const hash = funding.id('hex');
  funding.merklePath = new MerklePath(158, [[{ offset: 0, hash, txid: true }]]);
  roots.set(hash, funding);
  const deploy = new Transaction();
  deploy.addInput({ sourceTransaction: funding, sourceOutputIndex: 0, unlockingScriptTemplate: new P2PKH().unlock(key) });
  const payload = encodeStrictCbor({ req: { [profile]: { version: 1, params: { issuer: senderIdentityKey } } } });
  deploy.addOutput({ lockingScript: new OneColor().lock(null, 100n, key.toPublicKey().toHash(), payload), satoshis: 2000 });
  await deploy.sign();
  await db.submit(['tm_color'], deploy.toAtomicBEEF());
  const assetId = deploy.id('hex') + '_0';
  const derivationPrefix = nonce(), derivationSuffix = nonce();
  const recipient = new CachedKeyDeriver(key).derivePublicKey(
    colorProtocolID(assetId, derivationPrefix, derivationSuffix), COLOR_KEY_ID, receiver.identity);
  const remittance = { version: 1, assetId, derivationPrefix, derivationSuffix, senderIdentityKey };
  const payment = new Transaction();
  payment.addInput({ sourceTransaction: deploy, sourceOutputIndex: 0, unlockingScriptTemplate: new OneColor().unlock(key) });
  payment.addOutput({ lockingScript: new OneColor().lock(assetId, 100n, recipient.toHash()), satoshis: 7 });
  await payment.sign();
  return { payment, remittance };
}

function envelope(source, custody, amount) {
  const { assetId, senderIdentityKey, derivationPrefix, derivationSuffix } = custody;
  const key = {
    protocolID: colorProtocolID(assetId, derivationPrefix, derivationSuffix), keyID: COLOR_KEY_ID,
    counterparty: senderIdentityKey
  };
  const tx = new Transaction();
  tx.addInput({ sourceTransaction: source, sourceOutputIndex: 0, unlockingScript: new UnlockingScript() });
  const destination = PrivateKey.fromRandom().toPublicKey().toHash();
  tx.addOutput({ lockingScript: new OneColor().lock(assetId, amount, destination), satoshis: 1 });
  const request = (sighashType = 65) => ({ ...key, data: Utils.toArray(JSON.stringify({
    version: 1, tx: Array.from(tx.toAtomicBEEF()), inputIndex: 0, sighashType, ownedOutputs: []
  }), 'utf8') });
  return { tx, key, request };
}

function sendArgs(assetId, amount) {
  const destination = PrivateKey.fromRandom().toPublicKey().toHash();
  const lock = new OneColor().lock(assetId, amount, destination);
  return {
    description: 'Controlled handoff',
    labels: ColorPlan.toLabels({
      version: 1, assets: [assetId], operations: [{ assetId, operation: 'transfer' }],
      inputPositions: [], changePositions: [], sighashTypes: [], ownedOutputs: []
    }),
    outputs: [{ lockingScript: lock.toHex(), satoshis: 7, outputDescription: 'Recipient units' }],
    options: { randomizeOutputs: false, noSend: true }
  };
}

async function profileHandoff(db, roots, holder) {
  const { payment, remittance } = await issue(db, roots, holder);
  const { assetId, senderIdentityKey } = remittance;
  const txid = payment.id('hex');
  const request = (custom = remittance) => ({
    tx: payment.toAtomicBEEF(), description: 'Pending token receipt', outputs: [{
      outputIndex: 0, protocol: 'basket insertion',
      insertionRemittance: { basket: assetBasket(assetId, 'value'), customInstructions: JSON.stringify(custom) }
    }]
  });
  let routed = 0, admits = 0;
  const handler = {
    id: profile, versions: [1], operations: ['transfer'], sendPolicy: 'plain-nosend',
    checkDescriptor: ({ params }) => {
      if (params.issuer !== senderIdentityKey) throw new ProfileParamsError('Wrong issuer');
    },
    provider: () => ({ ...db, spendability: async (...args) => { routed++; return db.spendability(...args); } }),
    admitReceipt: async (context, receipt) => {
      admits++;
      assert.equal(context.assetId, assetId);
      assert.equal(receipt.txid, txid);
      assert.equal(receipt.outputIndex, 0);
      validate(receipt.tx, id => db.recorded(id));
      return { credit: 'pending' };
    }
  };
  const refused = [];
  const open = (h, store) => register(holder.wallet, db, h, store);
  for (const [h, name] of [
    [undefined, 'UnsupportedProfileError'], [{ ...handler, versions: [2] }, 'UnsupportedProfileError'],
    [{ ...handler, checkDescriptor: () => { throw new ProfileParamsError('Wrong issuer'); } }, 'ProfileParamsError']
  ]) {
    await assert.rejects(open(h).manager.internalizeAction(request(), app), { name });
    refused.push(name);
  }
  const store = new Map();
  const { color, manager, prompts } = open(handler, store);
  const balance = async (m, pending = false) => (await m.listOutputs({
    basket: 'p color balance ' + assetTag(assetId), ...(pending && { tags: ['color_offline'] })
  }, app)).totalOutputs;
  await assert.rejects(manager.internalizeAction(request({ ...remittance, profileData: { [profile]: 'fake' } }), app), /profileData/);
  assert.equal(admits, 0);
  assert.equal(await balance(manager), 0);
  await manager.internalizeAction(request(), app);
  assert.equal(admits, 1);
  const pending = await balance(manager, true);
  const args = sendArgs(assetId, 29n);
  const send = overrides => manager.createAction({ ...args, ...overrides }, app);
  await assert.rejects(send({ options: { randomizeOutputs: false } }), /plain noSend/);
  await assert.rejects(send({ labels: [expiry, ...args.labels] }), /plain noSend/);
  await assert.rejects(manager.createSignature(envelope(payment, remittance, 100n).request(), app), { name: 'ProfileParamsError' });
  await assert.rejects(send(), /insufficient|available|spendable|fund|balance/i);
  assert.equal(db.recorded(txid), undefined);
  assert.equal(prompts.filter(p => p.type === 'color_send').length, 0);
  await db.submit([colorTopic(assetId)], payment.toAtomicBEEF());
  await color.markSettled(txid);
  const settled = await balance(manager, true);
  const before = holder.recorded.length;
  const result = await send();
  const tx = Transaction.fromAtomicBEEF(result.tx);
  validate(tx, id => roots.get(id) ?? db.recorded(id));
  const broadcast = holder.recorded.length - before;
  const child = tx.id('hex');
  assert.equal(db.recorded(child), undefined);
  const change = await balance(manager, true);
  const sends = prompts.filter(p => p.type === 'color_send');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].handoff, true);
  assert.equal(sends[0].assets[0].keptAmount, '71');
  assert.equal(sends[0].assets[0].outgoingAmount, '29');
  assert.equal(sends[0].destinations[0].lockingScript, args.outputs[0].lockingScript);
  assert.equal(sends[0].satoshis.inputs - sends[0].satoshis.outputs, sends[0].satoshis.fee);
  assert.equal(prompts.filter(p => p.type === 'color_signature').length, 0);
  await db.submit([colorTopic(assetId)], tx.toAtomicBEEF());
  const resumed = open(handler, store);
  await resumed.color.markSettled(child);
  const writes = resumed.writes;
  await resumed.color.markSettled(child);
  assert.equal(resumed.writes, writes);
  const after = await balance(resumed.manager, true);
  const kept = await balance(resumed.manager);
  assert.ok(routed);
  return { txid, child, pending, settled, change, after, kept, broadcast, refused, admits,
    outgoing: sends[0].assets[0].outgoingAmount, approvals: sends.length, replayWrites: resumed.writes - writes };
}

async function signatures(db, sender, holder) {
  const deploy = await sender.send(sender);
  const assetId = deploy.tx.id('hex') + '_0';
  const { tx, remittance } = await sender.send(holder, assetId, 29n);
  await holder.receive(tx, remittance);
  const h = register(holder.wallet, db);
  const { manager, prompts } = h;
  const flag = async () => (await manager.getVersion({}, app)).version.slice(-2);
  const enabled = await flag();
  h.enabled = false;
  const guarded = await flag();
  h.enabled = true;
  const { key, request } = envelope(tx, remittance, 29n);
  const sign = args => manager.createSignature(args, app);
  await assert.rejects(sign({ ...key, hashToDirectlySign: Array(32).fill(1) }), /hashToDirectlySign/);
  await assert.rejects(sign(request(256)), /0\.\.255/);
  assert.equal(prompts.length, 0);
  h.allow = false;
  await assert.rejects(sign({ ...request(), seekPermission: false }), { name: 'ColorConsentDeclinedError' });
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].seekPermission, false);
  h.allow = true;
  const { publicKey } = await holder.wallet.getPublicKey({ ...key, forSelf: true });
  const scopes = [];
  for (const scope of [65, 67, 193, 195]) {
    const proposal = envelope(tx, remittance, 29n);
    const { signature } = await sign(proposal.request(scope));
    const prompt = prompts.at(-1);
    assert.equal(prompt.type, 'color_signature');
    assert.equal(prompt.assets[0].assetId, assetId);
    assert.equal(prompt.assets[0].outgoingAmount, '29');
    assert.equal(prompt.satoshis.fee, 6);
    assert.equal(prompt.destinations[0].lockingScript, proposal.tx.outputs[0].lockingScript.toHex());
    assert.deepEqual(prompt.signatures, [{ outpoint: tx.id('hex') + '.0', inputIndex: 0, sighashType: scope }]);
    proposal.tx.inputs[0].unlockingScript = new UnlockingScript().writeBin([...signature, scope])
      .writeBin(Utils.toArray(publicKey, 'hex'));
    validate(proposal.tx, id => db.recorded(id));
    scopes.push(scope);
  }
  assert.equal(prompts.length, scopes.length + 1);
  const before = holder.recorded.length;
  const args = sendArgs(assetId, 29n);
  await assert.rejects(manager.createAction(args, app), /expiry/);
  const services = holder.wallet.getServices();
  const record = services.postBeef;
  const anchors = [];
  services.postBeef = async (beef, ids) => {
    for (const id of ids) {
      const source = beef.findTxid(id).tx;
      assert.equal(source.id('hex'), id);
      validate(source, parent => db.roots.get(parent) ?? db.recorded(parent));
      assert.equal(source.outputs.some(o => o.lockingScript.toHex() === args.outputs[0].lockingScript), false);
      anchors.push(id);
      db.roots.set(id, source);
    }
    return record(beef, ids);
  };
  const result = await manager.createAction({ ...args, labels: [expiry, ...args.labels] }, app);
  const handoff = Transaction.fromAtomicBEEF(result.tx);
  validate(handoff, id => db.roots.get(id) ?? db.recorded(id));
  const child = handoff.id('hex');
  const broadcast = holder.recorded.slice(before).filter(id => id === child).length;
  assert.equal(anchors.length, 1);
  assert.equal(db.recorded(child), undefined);
  const sends = prompts.filter(p => p.type === 'color_send');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].handoff, true);
  assert.equal(sends[0].assets[0].outgoingAmount, '29');
  await db.submit([colorTopic(assetId)], result.tx);
  assert.equal(db.recorded(child).id('hex'), child);
  const balance = await holder.balance(assetId);
  return { enabled, guarded, txid: tx.id('hex'), child, scopes, broadcast, balance, anchors: anchors.length,
    requests: prompts.filter(p => p.type === 'color_signature').length, approvals: sends.length };
}

export async function exercise() {
  const roots = new Map();
  const db = new Provider(':memory:', api, roots);
  const holder = await host(db, roots);
  const sender = await host(db, roots);
  const receiver = await host(db, roots);
  try {
    return { appendix: appendix(), profile: await profileHandoff(db, roots, holder), signature: await signatures(db, sender, receiver) };
  } finally {
    await holder.close();
    await sender.close();
    await receiver.close();
    db.close();
  }
}
