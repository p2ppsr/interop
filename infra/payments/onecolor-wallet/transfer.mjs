// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. The adapter calls are real. Funding, custody, the
// unspent set and checkpoint responses are local fixtures, never a chain.
import assert from 'node:assert/strict';

const word = n => { const buf = Buffer.alloc(4); buf.writeUInt32LE(n); return buf; };
const checkpoint = Buffer.concat([
  word(536870912),
  Buffer.from('00000000671dfd660d887ae81a8bf85971bc511eda0b5e3a40c184680e01e722', 'hex').reverse(),
  Buffer.from('37e21a32b9664950143ef9bbf42f0592e52ddcfe10323ca2c7507c4d01c50010', 'hex').reverse(),
  word(1796494210), word(486604799), word(84727686)
]).toString('hex');

export function checkpointCalls() {
  return {
    getNetwork: async () => ({ network: 'testnet' }),
    getHeaderForHeight: async ({ height }) => {
      assert.equal(height, 44000);
      return { header: checkpoint };
    }
  };
}

export function person(app) {
  const key = app.sdk.PrivateKey.fromRandom();
  const wallet = new app.sdk.ProtoWallet(key);
  Object.assign(wallet, checkpointCalls());
  return { app, key, id: key.toPublicKey().toString(), wallet };
}

export function owner(person, instructions) {
  const { assetId, derivationPrefix, derivationSuffix, senderIdentityKey } = instructions;
  const { colorProtocolID, COLOR_KEY_ID } = person.app.cpm;
  return person.wallet.keyDeriver.derivePrivateKey(
    colorProtocolID(assetId, derivationPrefix, derivationSuffix), COLOR_KEY_ID, senderIdentityKey
  );
}

export function assertRecipient(person, tx, receipt, asset, amount) {
  const { Hash, Utils } = person.app.sdk;
  const info = JSON.parse(receipt.insertionRemittance.customInstructions);
  assert.equal(info.assetId, asset);
  const key = owner(person, info);
  const pkh = Hash.hash160(Utils.toArray(key.toPublicKey().toString(), 'hex'));
  const expected = new person.app.templates.OneColor().lock(asset, BigInt(amount), pkh);
  assert.equal(tx.outputs[0].lockingScript.toHex(), expected.toHex(), 'recipient mismatch');
}

// A repeated success must explicitly identify the previously filed output.
// It cannot represent another effective credit or another import attempt.
export function checkDuplicate(first, repeat, imports) {
  assert.equal(imports, 1);
  assert.equal(repeat.state, 'existing');
  assert.equal(repeat.txid, first.txid);
  assert.equal(repeat.id, first.id);
  assert.equal(repeat.units, first.units);
}

// Produce the minimum legitimate scripts at the createAction boundary.
// The lab checks that the adapter's exact output can be credited by its peer.
// It does not substitute for the separate CPM / storage integration lane.
export async function issueTransfer(sender, recipient, supply, quantity, interrupt = false) {
  const { wallet, id, app } = sender;
  const { PrivateKey, Transaction, LockingScript, Hash, Utils, P2PKH } = app.sdk;
  const color = new app.templates.OneColor();
  const coins = new P2PKH();
  const funding = new Transaction();
  const fundKey = PrivateKey.fromRandom();
  funding.addOutput({ satoshis: 6, lockingScript: coins.lock(fundKey.toPublicKey().toAddress()) });
  const change = Hash.hash160(Utils.toArray(id, 'hex'));
  let deploy, payment, asset, deployKey, recovery;
  let signatures = 0;
  wallet.createAction = async ({ labels, outputs }) => {
    const plan = app.cpm.ColorPlan.fromLabels(labels);
    assert.equal(outputs.length, 1);
    const target = outputs[0];
    assert.equal(target.satoshis, 1);
    const output = { satoshis: 1, lockingScript: LockingScript.fromHex(target.lockingScript) };
    if (plan.operations[0].operation === 'deploy-fixed') {
      assert(!deploy);
      deployKey = owner(sender, plan.ownedOutputs[0]);
      deploy = new Transaction();
      deploy.addInput({ sourceTransaction: funding, sourceOutputIndex: 0, unlockingScriptTemplate: coins.unlock(fundKey) });
      deploy.addOutput(output);
      deploy.addOutput({ satoshis: 4, lockingScript: coins.lock(fundKey.toPublicKey().toAddress()) });
      await deploy.sign();
      app.cpm.assertUnlocks(deploy, 0);
      asset = deploy.id('hex') + '_0';
      return { tx: deploy.toAtomicBEEF(), txid: deploy.id('hex') };
    }
    assert.deepEqual(plan.operations, [{ assetId: asset, operation: 'transfer' }]);
    assert(!payment);
    payment = new Transaction();
    payment.addInput({ sourceTransaction: deploy, sourceOutputIndex: 0, unlockingScriptTemplate: color.unlock(deployKey) });
    payment.addInput({ sourceTransaction: deploy, sourceOutputIndex: 1, unlockingScriptTemplate: coins.unlock(fundKey) });
    payment.addOutput(output);
    payment.addOutput({ satoshis: 1, lockingScript: color.lock(asset, BigInt(supply - quantity), change) });
    if (interrupt) await recovery?.beforeSign?.({
      transaction: payment, reference: Buffer.alloc(16, 44).toString('base64')
    });
    await payment.sign();
    signatures++;
    for (const i of [0, 1]) app.cpm.assertUnlocks(payment, i);
    if (interrupt) throw Error('Lost signed response');
    return { tx: payment.toAtomicBEEF(), txid: payment.id('hex') };
  };
  const issued = await app.actions.issueOrSend(wallet, id, String(supply));
  assert.equal(issued.id, asset);
  const invoke = options => app.actions.issueOrSend(wallet, id, String(quantity),
    { holding: issued, recipient: recipient.id, ...options });
  const lookup = history => async (token, points) => {
    assert.equal(token, asset);
    const outputs = [];
    for (const point of points) {
      const tx = [deploy, payment].find(t => t && point === t.id('hex') + '.0');
      if (tx && (tx !== deploy || !payment || history)) {
        outputs.push({ txid: tx.id('hex'), outputIndex: 0, beef: tx.toAtomicBEEF() });
      }
    }
    return { type: 'output-list', outputs };
  };
  const provider = { spendability: lookup(false), admission: lookup(true) };
  recovery = interrupt && await app.recovery?.prepareTransfer?.({
    app, wallet, sender: id, asset, recipient: recipient.id, quantity, provider
  });
  let sent;
  try {
    sent = recovery ? await recovery.send(invoke) : await invoke();
  } catch (error) {
    if (!interrupt || error.message !== 'Lost signed response') throw error;
    // A journal can recover the exact remittance. A transaction ID by itself
    // is never sufficient. The recipient independently checks the destination.
    const txid = payment.id('hex');
    const result = recovery && await recovery.recover({ txid, tx: payment.toAtomicBEEF() });
    sent = { txid, code: typeof result === 'string' ? result : result?.code };
  }
  assert.equal(sent.txid, payment.id('hex'));
  const point = sent.txid + '.0';
  const credits = new Set();
  const duplicate = Error('duplicate fixture credit');
  let imports = 0;
  recipient.wallet.listOutputs = async ({ basket, include }) => {
    assert.equal(basket, recipient.app.cpm.ASSETS_SELECTOR);
    assert.equal(include, 'locking scripts');
    // Reflect only a verified import. Overlay admission alone is not a credit.
    const outputs = credits.has(point) ? [{
      outpoint: point, spendable: true, satoshis: payment.outputs[0].satoshis,
      lockingScript: payment.outputs[0].lockingScript.toHex()
    }] : [];
    return { outputs, totalOutputs: outputs.length };
  };
  recipient.wallet.internalizeAction = async ({ tx, outputs }) => {
    imports++;
    const received = recipient.app.sdk.Transaction.fromAtomicBEEF(tx);
    assert.equal(received.id('hex'), sent.txid);
    assertRecipient(recipient, received, outputs[0], asset, quantity);
    if (credits.has(point)) throw duplicate;
    credits.add(point);
    return { accepted: true };
  };
  const accept = code => recipient.app.actions.receive(recipient.wallet, recipient.id, provider, code);
  if (interrupt) {
    let recovered = false;
    try {
      const result = await accept(sent.code ?? sent.txid);
      recovered = result.txid === sent.txid;
    } catch (error) {
      if (!error.message.includes('full TTN transfer code')) throw error;
    }
    return { signed: signatures, recipientCredit: credits.size * quantity, handoffRecovered: recovered };
  }
  await assert.rejects(accept(sent.code.replace(/:[0-9]+$/, ':' + (quantity + 1))), /do not match/);
  assert.equal(credits.size, 0);
  const accepted = await accept(sent.code);
  assert.equal(accepted.txid, sent.txid);
  assert.equal(credits.size, 1);
  assert.equal(imports, 1);
  assert.equal(accepted.id, asset);
  assert.equal(BigInt(accepted.units), BigInt(quantity));
  // Older adapters rely on the wallet's duplicate rejection. Accept only
  // that exact rejection or an explicit read of the original without writes.
  try {
    checkDuplicate(accepted, await accept(sent.code), imports);
  } catch (error) {
    if (error !== duplicate) throw error;
    assert.equal(imports, 2);
  }
  assert.equal(credits.size, 1);
  const units = payment.outputs.map(out => Number(app.templates.OneColor.decode(out.lockingScript).amount));
  const issuedUnits = Number(app.templates.OneColor.decode(deploy.outputs[0].lockingScript).amount);
  const facts = { issued: issuedUnits, recipient: units[0], change: units[1], credited: Number(accepted.units),
    signed: signatures, fixtureCredits: credits.size };
  return { facts, asset, payment };
}
