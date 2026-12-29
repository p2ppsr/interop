// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. A fresh loopback relay per case and no network-spendable funding.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { ATOMIC_BEEF, MerklePath, Transaction } from '@bsv/sdk';
import { digest } from '../../../src/json.mjs';
import { cases, seal, verify } from './proof-verify.mjs';

const [stackDir, frontend, output] = process.argv.slice(2);
assert.ok(output, 'Usage: node proof-run.mjs STACK FRONTEND OUTPUT.json');
let host;
const request = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const target = new URL(input instanceof Request ? input.url : input);
  assert.equal(target.origin, host);
  return request(input, { ...options, redirect: 'error' });
};
const { relay } = await import('./relay.mjs');
const { idValidator, stack } = await import('../peerpay-notice/relay.mjs');
const { wallet, identity, party, amount } = await import('../peerpay-notice/fixture.mjs');
const { AuthSocketServer } = await import('@bsv/authsocket');
const { PeerPayClient } = await import('../peerpay-notice/node_modules/@bsv/message-box-client/dist/mod.js');
const { application } = await import('./ui.mjs');
const app = application(resolve(frontend));
const validate = await idValidator(stackDir);
const rows = () => document.querySelectorAll('li').length;
const accept = () => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Accept');

async function until(condition) {
  const deadline = Date.now() + 6000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'Incomplete fixture delivery or review');
    await wait(10);
  }
}

async function exercise(name, repetition) {
  localStorage.clear();
  const box = await relay(validate);
  assert.match(box.host, /^http:\/\/127\.0\.0\.1:\d+$/);
  host = box.host;
  const alice = party(700 + repetition), bob = party(800 + repetition);
  const recipient = identity(bob);
  const sender = wallet(alice);
  const payer = new PeerPayClient({ walletClient: sender, messageBoxHost: host, currentNetwork: async () => 'test' });
  payer.queryAdvertisements = async () => [];
  const errors = [], ledger = [], deliveries = [];
  const io = new AuthSocketServer(box.listener, { wallet: box.serverWallet, onError: error => errors.push(error) });
  let attempts = 0, joins = 0;
  io.on('connection', async connection => {
    assert.equal(connection.identityKey, recipient);
    connection.on('joinRoom', async roomId => {
      assert.equal(roomId, recipient + '-payment_inbox');
      await connection.emit('joinedRoom', { roomId });
      joins++;
    });
    await connection.emit('authenticationSuccess', { status: 'success' });
  });

  // Recreate the app and wallet handle. Retain the same scoped receipt store and credit ledger.
  async function review(first) {
    const payee = wallet(bob, ledger);
    const credit = payee.internalizeAction.bind(payee);
    payee.internalizeAction = args => { attempts++; return credit(args); };
    const screen = app.mount(payee, host);
    // Observe the authenticated SDK result without replacing any payment objects.
    // A missing, unreadable or skipped message cannot satisfy suppression.
    const list = screen.client.listIncomingPaymentsPage.bind(screen.client);
    let decoded;
    screen.client.listIncomingPaymentsPage = async args => {
      const page = await list(args);
      decoded = page;
      return page;
    };
    try {
      await until(() => joins === deliveries.length && screen.events.includes('payments.inbox_loaded'));
      assert.equal(decoded.skipped, 0);
      assert.equal(decoded.payments.length, 1);
      const [{ sender, token, messageId }] = decoded.payments;
      assert.equal(sender, identity(alice));
      assert.equal(digest(messageId), deliveries.at(-1).notice);
      const tx = Transaction.fromAtomicBEEF(token.transaction);
      assert.equal(tx.id('hex') + ':' + (token.outputIndex ?? 0), deliveries.at(-1).outpoint);
      if (deliveries.at(-1).format === 'atomic') {
        assert.equal(digest(Uint8Array.from(token.transaction)), deliveries.at(-1).envelope);
      }
      await until(() => accept() || document.body.textContent.includes('No incoming payments'));
      const actionable = rows();
      if (first) assert.equal(actionable, 1, 'Original payment was never offered');
      if (actionable) {
        assert.equal(actionable, 1);
        assert.ok(accept());
        accept().click();
        await until(() => screen.events.includes('accepted') || screen.events.includes('failed'));
      }
      if (first) {
        assert.ok(screen.events.includes('accepted'));
        assert.equal(ledger.length, 1);
        assert.equal(box.acks.length, 1);
      }
      const result = screen.events.find(event => event === 'accepted' || event === 'failed') ?? 'none';
      return { actionable, result };
    } finally {
      screen.unmount();
      await screen.client.disconnectWebSocket();
    }
  }
  async function deliver(token, reuseId = false) {
    await payer.sendMessage({ recipient, messageBox: 'payment_inbox', maximumPayment: 0,
      body: JSON.stringify(token) }, host);
    assert.equal(box.rows.length, 1);
    const [notice] = box.rows;
    assert.equal(notice.recipient, recipient);
    assert.ok(JSON.parse(notice.body).encryptedMessage);
    // A synthetic relay can recycle the first ID after acknowledgement.
    if (reuseId) notice.messageId = box.acks[0].id;
    const atomic = Buffer.from(token.transaction).readUInt32LE() === ATOMIC_BEEF;
    const tx = atomic ? Transaction.fromAtomicBEEF(token.transaction) : Transaction.fromBEEF(token.transaction);
    assert.equal(tx.id('hex'), sender.state.original.id('hex'));
    deliveries.push({
      format: atomic ? 'atomic' : 'plain',
      outpoint: tx.id('hex') + ':' + (token.outputIndex ?? 0),
      envelope: digest(Uint8Array.from(token.transaction)),
      notice: digest(notice.messageId),
      proof: tx.merklePath ? 'subject' : tx.inputs[0].sourceTransaction?.merklePath ? 'parent' : 'none'
    });
  }
  try {
    const token = await payer.createPaymentToken({ recipient, amount });
    const tx = Transaction.fromAtomicBEEF(token.transaction);
    await deliver(name === 'plain-beef' ? { ...token, transaction: tx.toBEEF() } : token);
    await review(true);
    // Only the distinct-payment control constructs another original.
    if (name === 'reused-id') {
      await deliver(await payer.createPaymentToken({ recipient, amount }), true);
    } else {
      const parent = tx.inputs[0].sourceTransaction;
      if (name === 'parent-proof') parent.merklePath = MerklePath.fromCoinbaseTxidAndHeight(parent.id('hex'), 42000);
      if (name === 'subject-proof') tx.merklePath = MerklePath.fromCoinbaseTxidAndHeight(tx.id('hex'), 42001);
      await deliver({ ...token, transaction: tx.toAtomicBEEF() });
    }
    const reopened = await review(false);
    return { name, repetition, deliveries, reopened, attempts,
      credits: ledger.map(entry => entry.txid + ':' + entry.outputIndex),
      created: sender.state.created, signed: sender.state.signed,
      acks: box.acks.map(ack => digest(ack.id)), retained: box.rows.length };
  } finally {
    box.listener.closeAllConnections();
    await io.close();
    if (errors.length) throw errors[0];
  }
}

try {
  const trials = [];
  for (const repetition of [1, 2]) {
    for (const name of cases) trials.push(await exercise(name, repetition));
  }
  const report = seal({ stack, sources: app.hashes, versions: app.versions, trials });
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(verify(report));
} finally {
  app.close();
}
