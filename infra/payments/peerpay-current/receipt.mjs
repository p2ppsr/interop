// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Run sequentially in a dedicated process. The relay stores decoded messages.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { resolve } from 'node:path';
import { digest, hashJson } from '../../../src/json.mjs';
import { runReceiptPickup } from '../../../src/payment-pickup.mjs';

const host = 'https://relay.invalid', network = 'test';
const id = 'wallet-payment-v1-00000000-0000-4000-8000-000000000001';
const inbox = 'payment_inbox', receipts = 'wallet-payment-receipts-v1';
let active = false;

export async function collectReceipt(frontend, signed) {
  assert.equal(typeof signed, 'boolean');
  assert.equal(active, false, 'Collect one receipt trace at a time');
  active = true;
  const restore = [];
  function replace(target, name, method) {
    const prior = target[name];
    restore.push(() => { target[name] = prior; });
    target[name] = method;
  }
  let attempted = false;
  const offline = () => { attempted = true; assert.fail('Network access disabled'); };
  try {
    replace(globalThis, 'fetch', offline);
    replace(Socket.prototype, 'connect', offline);
    const dependency = createRequire(resolve(frontend, 'package.json'));
    const { packages } = JSON.parse(readFileSync(resolve(frontend, 'package-lock.json')));
    for (const [name, version] of [['message-box-client', '2.11.0'], ['sdk', '4.6.0']]) {
      const manifest = resolve(frontend, 'node_modules/@bsv', name, 'package.json');
      const pin = packages['node_modules/@bsv/' + name];
      assert.ok(pin.integrity);
      assert.equal(pin.version, version);
      assert.equal(JSON.parse(readFileSync(manifest)).version, version);
    }
    const nested = createRequire(dependency.resolve('@bsv/message-box-client'));
    assert.equal(nested.resolve('@bsv/sdk'), dependency.resolve('@bsv/sdk'));
    const { MessageBoxClient, PeerPayClient } = dependency('@bsv/message-box-client');
    const { amount, identity, journal, party, wallet } = await import('../peerpay-notice/fixture.mjs');
    const alice = party(501), bob = party(502);
    const sender = identity(alice), recipient = identity(bob);
    const intent = { id, network, host, sender, recipient, amount };
    const saved = journal(), ledger = [], events = [], rows = new Map();
    const attempts = [], verifications = [];
    const payer = wallet(alice), payee = wallet(bob, ledger);
    const client = walletClient => new PeerPayClient({
      walletClient, messageBoxHost: host, currentNetwork: async () => network
    });
    const from = client(payer), to = client(payee);
    // Count attempts before validation, including errors caught by the client.
    const forbid = action => () => { attempts.push(action); assert.fail('Unexpected wallet action'); };
    payer.internalizeAction = forbid('payer import');
    payer.createSignature = forbid('payer signature');
    payer.abortAction = payee.abortAction = forbid('abort');
    for (const [operation, event] of [['createAction', 'create'], ['signAction', 'sign']]) {
      const act = payer[operation].bind(payer);
      payer[operation] = async args => {
        attempts.push(event);
        events.push(event);
        return act(args);
      };
      payee[operation] = forbid('payee ' + event);
    }
    const original = structuredClone(await from.prepareRecoverablePayment(intent, saved));
    const { txid, outputIndex, token } = original;
    assert.equal(txid, payer.state.original.id('hex'));
    const { derivationPrefix, derivationSuffix } = token.customInstructions;
    const scope = hashJson([network, sender, recipient, id, derivationPrefix, derivationSuffix]);
    const project = row => ({ outpoint: row.txid + ':' + row.outputIndex, amount: row.amount, scope });
    const credit = { network, sender, recipient, txid, outputIndex, amount };
    const data = [...Buffer.from(JSON.stringify([receipts, network, id, sender, recipient, txid, outputIndex, amount]))];
    const receiptId = digest(Buffer.from(data));
    const statement = { data, protocolID: [1, 'wallet payment receipt'], keyID: 'v1' };
    let issued, altered;
    const signReceipt = payee.createSignature.bind(payee);
    payee.createSignature = async args => {
      attempts.push('issue');
      assert.deepEqual(ledger, [credit]);
      assert.deepEqual({ ...args, data: [...args.data] }, { ...statement, counterparty: sender });
      const result = await signReceipt(args);
      issued = [...result.signature];
      return result;
    };
    const verify = payer.verifySignature.bind(payer);
    payer.verifySignature = async args => {
      const call = { valid: false };
      verifications.push(call);
      call.request = { ...args, data: [...args.data], signature: [...args.signature] };
      const result = await verify(args);
      call.valid = result.valid;
      return result;
    };
    const internalize = payee.internalizeAction.bind(payee);
    payee.internalizeAction = async args => {
      attempts.push('credit');
      assert.deepEqual(args.outputs[0].paymentRemittance, { derivationPrefix, derivationSuffix, senderIdentityKey: sender });
      const result = await internalize(args);
      assert.deepEqual(ledger, [credit]);
      events.push('credit');
      return result;
    };
    const transport = MessageBoxClient.prototype;
    replace(transport, 'sendMessage', async function (message, route) {
      const payment = message?.messageBox === inbox;
      attempts.push(payment ? 'deliver' : 'receipt');
      const { messageId, recipient: dest, messageBox, maximumPayment, body } = message;
      const author = await this.getIdentityKey();
      assert.deepEqual([route, maximumPayment, rows.has(messageBox)], [host, 0, false]);
      assert.deepEqual([author, dest, messageBox, messageId], payment
        ? [sender, recipient, inbox, id] : [recipient, sender, receipts, receiptId]);
      const decoded = JSON.parse(body);
      if (!payment) {
        assert.deepEqual(ledger, [credit]);
        assert.deepEqual(decoded, { signature: issued });
      }
      rows.set(messageBox, { sender: author, messageId, body: decoded, ackRevision: hashJson([messageId, body]) });
      events.push(payment ? 'deliver' : 'receipt');
      return { status: 'success', messageId };
    });
    let receiptReads = 0;
    async function list({ messageBox, host: route, messageId }) {
      assert.equal(route, host);
      assert.ok(messageBox === inbox || messageBox === receipts);
      assert.equal(await this.getIdentityKey(), messageBox === inbox ? recipient : sender);
      if (messageId !== undefined) assert.equal(messageId, messageBox === inbox ? id : receiptId);
      if (messageBox === receipts) receiptReads++;
      const row = structuredClone(rows.get(messageBox));
      if (messageBox === receipts && altered) row.body.signature = [...altered];
      return row ? [row] : [];
    }
    replace(transport, 'listMessages', list);
    replace(transport, 'listMessagesLite', list);
    replace(transport, 'acknowledgeInboxMessage', async function (messageId, route, revision) {
      attempts.push('ack');
      assert.equal(await this.getIdentityKey(), recipient);
      assert.deepEqual([messageId, route, revision], [id, host, rows.get(inbox).ackRevision]);
      assert.deepEqual(ledger, [credit]);
      rows.delete(inbox);
      events.push('ack');
      return 'success';
    });
    await from.deliverRecoverablePayment(intent, saved);
    if (signed) {
      const result = await to.acceptPaymentWithReceipt(id, network, host, async () => structuredClone(ledger));
      assert.ok(result.receiptSent && result.acknowledged);
    } else {
      const incoming = await to.listIncomingPayments(host);
      assert.equal(incoming.length, 1);
      await to.acceptPayment(incoming[0]);
    }
    async function checkReceipt(origin) {
      const before = receiptReads;
      const verified = await origin.verifyPaymentReceipt(intent, saved);
      assert.equal(receiptReads, before + 1);
      const request = { ...statement, counterparty: recipient, signature: altered ?? issued };
      assert.deepEqual(verifications.splice(0), signed ? [{ request, valid: !altered }] : []);
      return verified;
    }
    if (signed) {
      // Change only the returned signature. The saved row remains intact for both reads.
      altered = [...issued];
      altered[altered.length - 1] ^= 1;
      assert.equal(await checkReceipt(from), false);
      altered = undefined;
    }
    async function read(origin, receiver) {
      const verified = await checkReceipt(origin);
      const remaining = (await receiver.listIncomingPayments(host)).length;
      assert.equal(remaining, Number(rows.has(inbox)));
      assert.deepEqual(ledger, [credit]);
      const retained = saved.load(id);
      assert.deepEqual(retained, original);
      // Project the SDK results onto the trace's sender fields.
      return { verified, state: verified ? 'received' : 'submitted', requiresPayment: !retained,
        requiresDelivery: !events.includes('deliver'), credits: ledger.map(project), remaining };
    }
    events.push('recheck');
    const reads = [await read(from, to)];
    events.push('restart');
    reads.push(await read(client(payer), client(payee)));
    assert.deepEqual(attempts, ['create', 'sign', 'deliver', 'credit', ...(signed ? ['issue', 'receipt'] : []), 'ack']);
    return { original: project(credit), events, reads };
  } finally {
    for (const undo of restore.reverse()) undo();
    active = false;
    assert.equal(attempted, false, 'Unexpected network request');
  }
}

// This CLI tests a known pair of synthetic controls. Preserve the complete
// observations even when a regression means the self-test cannot pass.
export function emitReceiptSelfTest({ pins, attempts }) {
  console.log(JSON.stringify({ claim: 'LAB_SELF_TEST_ONLY', pins, attempts }, null, 2));
  const matches = (index, issuance, receipt) => {
    const result = attempts?.[index];
    return result?.plan?.issuance === issuance && result.outcome === 'PASS' && result.receipt === receipt;
  };
  if (!Array.isArray(attempts) || attempts.length !== 2 ||
      !matches(0, 'unsupported', 'UNSUPPORTED') || !matches(1, 'signed', 'VERIFIED')) {
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  const frontend = process.argv[2];
  assert.ok(frontend, 'Supply the installed package directory');
  const source = file => digest(readFileSync(new URL(file, import.meta.url)));
  const pins = {
    driver: source('./receipt.mjs'), observer: source('../../../src/payment-pickup.mjs'),
    fixture: source('../peerpay-notice/fixture.mjs'), fixtureLock: source('../peerpay-notice/package-lock.json'),
    clientLock: digest(readFileSync(resolve(frontend, 'package-lock.json'))), node: process.version
  };
  const attempts = [];
  for (const issuance of ['unsupported', 'signed']) {
    const collect = () => collectReceipt(frontend, issuance === 'signed');
    attempts.push(await runReceiptPickup(collect, { amount: 731, issuance }));
  }
  emitReceiptSelfTest({ pins, attempts });
}
