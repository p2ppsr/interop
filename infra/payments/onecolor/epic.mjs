// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. A spendability decision belongs to the independent
// fixture service. The host never sends a payment to an external network.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Hash, LockingScript, MerklePath, P2PKH, PrivateKey, Transaction, Utils } from '@bsv/sdk';
import * as api from '@bsv/overlay-topics';
import { maybeDecryptMetadata } from '@bsv/wallet-toolbox-client';
import { ColorPlan, COLOR_KEY_ID, ISSUE, assetBasket, colorProtocolID, colorTopic } from '@bsv/color-permission-module';
import { OneColor } from '@bsv/templates';
import { host } from './wallet.mjs';
import { point, Provider, validate } from './provider.mjs';

const app = 'lab.example';
const nonce = () => randomBytes(16).toString('base64');

// A native EPIC token carrier is one satoshi. The general component lane uses
// seven and intentionally supports different satoshi amounts.
async function transfer(payer, beneficiary, assetId = ISSUE) {
  const deploy = assetId === ISSUE;
  const custody = { assetId, senderIdentityKey: payer.identity, derivationPrefix: nonce(), derivationSuffix: nonce() };
  const { publicKey } = await payer.wallet.getPublicKey({
    protocolID: colorProtocolID(assetId, custody.derivationPrefix, custody.derivationSuffix),
    keyID: COLOR_KEY_ID, counterparty: beneficiary.identity, forSelf: deploy
  });
  const script = new OneColor().lock(deploy ? null : assetId, 100n, Hash.hash160(Utils.toArray(publicKey, 'hex')));
  const labels = ColorPlan.toLabels({
    version: 1, assets: [assetId], ownedOutputs: deploy ? [{ outputIndex: 0, ...custody }] : [],
    operations: [{ assetId, operation: deploy ? 'deploy-fixed' : 'transfer' }],
    inputPositions: [], changePositions: [], sighashTypes: []
  });
  const action = await payer.manager.createAction({
    description: 'Native issuance fixture', labels,
    outputs: [{ lockingScript: script.toHex(), satoshis: 1, outputDescription: 'Native token carrier' }],
    options: { randomizeOutputs: false }
  }, app);
  const tx = Transaction.fromAtomicBEEF(action.tx);
  if (!deploy) await beneficiary.receive(tx, { version: 1, ...custody });
  return tx;
}

async function pay(db, asset, plan) {
  assert.equal(plan.inputs.length, 1);
  assert.equal(plan.change.length, 1);
  const [source] = plan.inputs;
  const [change] = plan.change;
  const funder = PrivateKey.fromRandom();
  const sat = new Transaction();
  sat.addOutput({ satoshis: 1000, lockingScript: new P2PKH().lock(funder.toAddress()) });
  const id = sat.id('hex');
  sat.merklePath = new MerklePath(158, [[{ offset: 0, hash: id, txid: true }]]);
  db.roots.set(id, sat);
  const payment = new Transaction();
  payment.addInput({ sourceTransaction: source.tx, sourceOutputIndex: source.vout,
    unlockingScriptTemplate: { sign: source.sign } });
  payment.addInput({ sourceTransaction: sat, sourceOutputIndex: 0, unlockingScriptTemplate: new P2PKH().unlock(funder) });
  payment.addOutput({
    satoshis: 1, lockingScript: new OneColor().lock(asset, 35n, PrivateKey.fromRandom().toPublicKey().toHash())
  });
  payment.addOutput({ satoshis: change.satoshis, lockingScript: LockingScript.fromHex(change.lockingScript) });
  await plan.preflight(payment);
  await payment.sign();
  validate(payment, hash => db.roots.get(hash) ?? db.recorded(hash));
  const topic = [colorTopic(asset)];
  const beef = payment.toAtomicBEEF();
  await db.submit(topic, beef);
  const observed = await db.spendability(asset, [point(source.tx), point(payment), point(payment, 1)]);
  const outputs = observed.outputs.map(o => {
    assert.equal(o.txid, payment.id('hex'));
    return Number(OneColor.decode(Transaction.fromBEEF(o.beef, o.txid).outputs[o.outputIndex].lockingScript).amount);
  });
  await assert.rejects(plan.preflight(payment), /unadmitted actual token/);
  return { child: payment.id('hex'), outputs, checks: ['external', 'host', 'spent'] };
}

export async function funding(walletColorFunding, deployment) {
  const roots = new Map(), db = new Provider(':memory:', api, roots);
  const issuer = await host(db, roots);
  const recipient = await host(db, roots);
  try {
    const deploy = await transfer(issuer, issuer);
    const asset = deploy.id('hex') + '_0';
    const token = deployment ? deploy : await transfer(issuer, recipient, asset);
    const txid = token.id('hex');
    const payer = deployment ? issuer : recipient;
    const balance = await payer.balance(asset);
    assert.equal(balance, 100);
    let offline = false;
    const spendable = async (selected, tx, index) => {
      if (offline || asset !== selected || tx.id('hex') !== txid || index !== 0) return false;
      const answer = await db.spendability(selected, [point(token)]);
      return answer.outputs.length === 1 && answer.outputs[0].txid === txid && answer.outputs[0].outputIndex === 0;
    };
    assert.ok(await spendable(asset, token, 0));
    const external = { wallet: payer.manager, originator: app, spendable };
    const policy = { wallet: payer.wallet, walletHost: true, spendable };
    // Verify what the unwrapped host will see. Do not replace its wallet, pass
    // decrypted instructions into EPIC, or expose any remittance in evidence.
    const listing = await payer.wallet.listOutputs({ basket: assetBasket(asset, 'value'), includeCustomInstructions: true });
    assert.equal(listing.outputs.length, 1);
    const raw = listing.outputs[0].customInstructions;
    const plain = await maybeDecryptMetadata(payer.wallet, raw, app);
    const selector = JSON.parse(plain).assetId;
    assert.equal(selector, deployment ? ISSUE : asset);
    const encrypted = plain !== raw;
    assert.equal(encrypted, true);
    const facts = { txid, encrypted, balance };
    await assert.rejects(walletColorFunding({ ...policy, spendable: async () => false })(asset, 35n), /insufficient admitted/);
    let proposal;
    try {
      proposal = await walletColorFunding(external)(asset, 35n);
    } catch (err) {
      if (!deployment || !/insufficient admitted/.test(err.message)) throw err;
      await assert.rejects(walletColorFunding(policy)(asset, 35n), /insufficient admitted/);
      return { ...facts, reason: 'ADMITTED_ISSUANCE_NOT_SELECTED' };
    }
    assert.equal(proposal.inputs.length, 0);
    assert.equal(proposal.change.length, 0);
    const actual = new Transaction();
    actual.addInput({ sourceTransaction: token, sourceOutputIndex: 0 });
    await proposal.preflight(actual);
    offline = true;
    await assert.rejects(proposal.preflight(actual), /unadmitted actual token/);
    offline = false;
    let plan;
    try {
      plan = await walletColorFunding(policy)(asset, 35n);
    } catch (err) {
      if (!(err instanceof SyntaxError) || !err.stack.includes('custodyInput')) throw err;
      return { ...facts, reason: 'HOST_COULD_NOT_READ_CUSTODY' };
    }
    assert.equal(plan.inputs[0].tx.id('hex'), txid);
    offline = true;
    await assert.rejects(plan.preflight(actual), /unadmitted actual token/);
    offline = false;
    return { ...facts, ...await pay(db, asset, plan) };
  } finally {
    await issuer.close();
    await recipient.close();
    db.close();
  }
}
