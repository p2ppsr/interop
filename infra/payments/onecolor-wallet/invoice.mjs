// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Initialize immediately after signing. The real
// applications own delivery, receipt verification and collection on reopen.
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { digest } from '../../../src/json.mjs';
import { assertRecipient, issueTransfer, person } from './transfer.mjs';

const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex'));
const base64 = data => Buffer.from(data).toString('base64');
const id = tx => tx.id('hex');
const pub = key => key.toPublicKey().toString();

async function signedPayment(payer, payee) {
  const { sdk, protocol, profiles, core, chain, epic, cpm } = payer.app;
  const { PrivateKey, Transaction, UnlockingScript, LockingScript, PushDrop, MerklePath } = sdk;
  const { asset, payment: holdings } = await issueTransfer(payer, payee, 100, 29);
  const viewers = [PrivateKey.fromRandom(), PrivateKey.fromRandom()];
  const profile = profiles.profileId('1color-invoice');
  const order = {
    asset, payer: payer.id, payee: payee.id, chain: chain.ttn, profile, amount: '29',
    viewer: pub(viewers[0]), request: Buffer.from(protocol.freshInvoiceId()).toString('hex')
  };
  const q = protocol.freshInvoiceId();
  const anchor = new Transaction();
  anchor.addOutput({ satoshis: 1, lockingScript: LockingScript.fromHex('51') });
  const c = core.outpoint(id(anchor), 0);
  const roles = await protocol.deriveInvoiceKeys(payee.wallet, q, bytes(payer.id), 'payee');
  const [p] = await protocol.createSealedOptions(payee.wallet, {
    c, q, ...roles, chain: bytes(chain.ttn)
  }, [{
    profile, url: 'https://invoice.ttn.invalid/epic', payer: bytes(payer.id), payee: bytes(payee.id),
    amount: '29', asset, expires: Math.floor(Date.now() / 1000) + 1200, ...roles
  }], { payer: bytes(order.viewer), merchant: bytes(pub(viewers[1])) });
  const marker = new Transaction();
  marker.addInput({ sourceTransaction: anchor, sourceOutputIndex: 0, unlockingScript: new UnlockingScript() });
  marker.addOutput({ satoshis: 1, lockingScript: LockingScript.fromBinary(
    core.registrationScript({ c, p }, profiles.invoiceSuffix(roles.settleKey, roles.cancelKey))
  ) });
  const code = core.encodeCode(core.readRegistration(marker).digest, 'epic-unsafe');
  const roots = new Map();
  // Test-only one-leaf proofs. Nothing here asserts live TTN inclusion.
  for (const [offset, tx] of [marker, holdings].entries()) {
    tx.merklePath = MerklePath.fromCoinbaseTxidAndHeight(id(tx), 45000 + offset);
    roots.set(tx.merklePath.blockHeight, id(tx));
  }
  for (const [i, actor] of [payer, payee].entries()) {
    const local = actor.app.sdk.Transaction.fromAtomicBEEF(marker.toAtomicBEEF());
    const { terms } = await actor.app.epic.openTerms(actor.wallet, order, viewers[i].toHex(32), local, code, i === 1);
    assert.equal(terms.asset, asset);
    assert.equal(terms.amount, '29');
  }
  const receipt = {
    protocol: 'basket insertion', outputIndex: 0,
    insertionRemittance: {
      basket: cpm.assetBasket(asset, 'value'),
      customInstructions: JSON.stringify({
        version: 1, assetId: asset, senderIdentityKey: payer.id,
        derivationPrefix: base64(sdk.Random(16)), derivationSuffix: base64(sdk.Random(16))
      })
    }
  };
  const script = await epic.destination(payer.wallet, undefined, order, receipt, false);
  assert.equal(await payee.app.epic.destination(payee.wallet, undefined, order, receipt, true), script);
  const tx = new Transaction();
  tx.addInput({ sourceTransaction: marker, sourceTXID: id(marker), sourceOutputIndex: 0, unlockingScript: new UnlockingScript() });
  tx.addInput({ sourceTransaction: holdings, sourceTXID: id(holdings), sourceOutputIndex: 1, unlockingScript: new UnlockingScript() });
  tx.addOutput({ satoshis: 1, lockingScript: LockingScript.fromHex(script) });
  const color = new payer.app.templates.OneColor();
  const hash = sdk.Hash.hash160(Array.from(bytes(payer.id)));
  tx.addOutput({ satoshis: 1, lockingScript: color.lock(asset, 42n, hash) });
  const template = base64(tx.toBinary());
  const signature = await new PushDrop(payer.wallet).unlock(
    [2, 'epic invoice spend'], base64(q) + ' payer', payee.id, 'all', false, 1, marker.outputs[0].lockingScript
  ).sign(tx, 0);
  tx.inputs[0].unlockingScript = new UnlockingScript([{ op: 0 }, ...signature.chunks]);
  tx.inputs[1].unlockingScript = await color.unlock(payer.key).sign(tx, 1);
  assert.equal(epic.checkPlan(tx, id(marker), asset, script).vin, 0);
  for (const n of [0, 1]) cpm.assertUnlocks(tx, n);
  const beef = base64(tx.toAtomicBEEF());
  return { asset, code, order, marker: id(marker), receipt, txid: id(tx), template, roots, beef };
}

export async function replay(left, right, fault) {
  const payer = person(left), issuer = person(right);
  const { asset, code, marker, receipt, txid, beef, roots, order, template } = await signedPayment(payer, issuer);
  const storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, data) => storage.set(key, data)
    }
  });
  const key = (role, actor) => ['epic-ttn-1color-v1', role, actor.id, asset].join('/');
  const common = { asset, code, marker, receipt, order };
  storage.set(key('payer', payer), JSON.stringify({ ...common, stage: 'signed', txid, beef }));
  storage.set(key('issuer', issuer), JSON.stringify({ ...common, stage: 'authorized', template }));
  const blob = Array.from(Buffer.from(beef, 'base64'));
  const lookup = async (a, points) => {
    assert.equal(a, asset);
    return { type: 'output-list', outputs: points.map(point => {
      assert([txid + '.0', txid + '.1'].includes(point));
      return { beef: blob, txid, outputIndex: Number(point.at(-1)) };
    }) };
  };
  let settled, deposits = 0, attempts = 0, credit = 0, signCalls = 0;
  const messages = [];
  const provider = {
    spendability: lookup, admission: lookup,
    async submit(topics, bytes) {
      assert.deepEqual(topics, ['tm_color_' + asset]);
      assert.equal(base64(bytes), beef);
    }
  };
  async function epicFetch(path, { body }) {
    const args = JSON.parse(body);
    const ok = data => ({ ok: true, json: async () => data });
    if (path === '/settle') {
      assert.deepEqual(args, { code, receipt, beef });
      messages.push(digest(body));
      if (!settled) {
        settled = JSON.stringify({ marker, payment: { txid, receipt, beef } });
        deposits++;
        return { ok: false, status: 422 };
      }
      return ok({ txid });
    }
    assert.equal(path, '/status');
    if (args.tip) return ok({ genesis: left.chain.ttn, height: 46000 });
    if (args.root) return ok({ height: args.root, merkleRoot: roots.get(args.root) });
    if (args.observe) { assert.equal(args.observe, txid); return ok({}); }
    assert.deepEqual(args, { code });
    return ok(JSON.parse(settled));
  }
  for (const { wallet } of [payer, issuer]) {
    wallet.createAction = wallet.signAction = async () => { signCalls++; throw Error('second signature request'); };
  }
  issuer.wallet.listOutputs = async () => ({
    outputs: credit ? [{ outpoint: txid + '.0', spendable: true }] : [], totalOutputs: credit ? 1 : 0
  });
  await right.recovery?.attachReceiptStore?.({
    app: right, wallet: issuer.wallet,
    observe: () => ({ txid, receipt: structuredClone(receipt), credit, tx: [...blob] })
  });
  issuer.wallet.internalizeAction = async ({ tx, outputs }) => {
    attempts++;
    assert.equal(base64(tx), beef);
    const local = right.sdk.Transaction.fromAtomicBEEF(tx);
    assertRecipient(issuer, local, outputs[0], asset, 29);
    if (fault === 'before' && attempts === 1) throw Error('interruption before credit');
    credit += 29;
    if (fault === 'after' && attempts === 1) throw Error('interruption after credit');
    return { accepted: true };
  };
  const open = (role, actor) => actor.app.epic.connectInvoice({
    role, wallet: actor.wallet, colorWallet: actor.wallet, epicFetch, originator: 'color.local'
  }, provider, asset);
  const pay = () => open('payer', payer);
  const collect = () => open('issuer', issuer);
  await assert.rejects((await pay()).deliver(), /422/);
  assert.equal((await pay()).summary().stage, 'signed');
  await (await pay()).deliver();
  assert.equal((await pay()).summary().stage, 'paid');
  assert.equal(new Set(messages).size, 1);
  if (fault) await assert.rejects((await collect()).collect(), /interruption/);
  let review = false;
  try {
    await (await collect()).collect();
    await (await collect()).collect();
  } catch (error) {
    if (fault !== 'before' || !error.message.includes('Reconcile the existing receipt')) throw error;
    review = true;
  }
  return { delivered: messages.length, distinct: new Set(messages).size, deposits, signCalls,
    attempts, credit, review, stage: (await collect()).summary().stage };
}
