// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Use public source artifacts, isolated identities and a local authenticated relay.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { digest, hashJson } from '../../../src/json.mjs';

const [stackDir, frontend, output] = process.argv.slice(2);
assert.ok(output, 'Usage: node run.mjs STACK FRONTEND OUTPUT.json');
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const target = new URL(input instanceof Request ? input.url : input);
  assert.ok(target.protocol === 'http:' && target.hostname === '127.0.0.1' && target.port);
  return nativeFetch(input, { ...options, redirect: 'error' });
};
const { relay } = await import('./relay.mjs');
const { idValidator, stack } = await import('../peerpay-notice/relay.mjs');
const { wallet, identity, party, amount } = await import('../peerpay-notice/fixture.mjs');
const { AuthSocketServer } = await import('@bsv/authsocket');
const { PeerPayClient: Sender } = await import('../peerpay-notice/node_modules/@bsv/message-box-client/dist/mod.js');
const { application } = await import('./ui.mjs');
const app = application(resolve(frontend));
const validate = await idValidator(stackDir);
const button = label => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label);
const rows = () => [...document.querySelectorAll('li')];
const empty = () => document.body.textContent.includes('No incoming payments');
async function until(condition, message) {
  const deadline = Date.now() + 6000;
  while (!condition()) {
    if (Date.now() >= deadline) assert.fail(message);
    await wait(10);
  }
}

async function exercise(name, repetition) {
  const box = await relay(validate);
  const alice = party(400 + repetition), bob = party(500 + repetition);
  const recipient = identity(bob);
  const sender = wallet(alice);
  const payer = new Sender({ walletClient: sender, messageBoxHost: box.host, currentNetwork: async () => 'test' });
  payer.queryAdvertisements = async () => [];
  const ledger = [];
  let alternate;
  const errors = [];
  const io = new AuthSocketServer(box.listener, { wallet: box.serverWallet, onError: err => errors.push(err) });
  const record = { name, repetition, outcome: 'PASS' };
  const room = recipient + '-payment_inbox';
  let client, screen, socket, notice, release, subscriptions = 0;
  let attempts = 0, decryptions = 0, refuse = name === 'listener-refused', reconnect;
  const reconnectGate = new Promise(resolve => { reconnect = resolve; });
  io.on('connection', async connection => {
    assert.equal(connection.identityKey, recipient);
    if (refuse) {
      refuse = false;
      await connection.emit('authenticationFailed', { status: 'error' });
      connection.ioSocket.disconnect(true);
      return;
    }
    if (name === 'rejoin' && subscriptions === 1) await reconnectGate;
    connection.on('joinRoom', async id => {
      assert.equal(id, room);
      socket = connection;
      subscriptions++;
      await connection.emit('joinedRoom', { roomId: id });
    });
    await connection.emit('authenticationSuccess', { status: 'success' });
  });
  async function open() {
    const payee = wallet(bob, ledger);
    const internalize = payee.internalizeAction.bind(payee);
    const decrypt = payee.decrypt.bind(payee);
    payee.internalizeAction = async args => { attempts++; return internalize(args); };
    payee.decrypt = async args => { const result = await decrypt(args); decryptions++; return result; };
    const refused = refuse;
    screen = app.mount(payee, box.host);
    client = screen.client;
    if (refused) {
      await until(() => screen.events.includes('payments.live_listener_failed'), 'No listener failure surfaced');
      await wait(40);
      assert.ok(button('Try again'), 'No action to restore live updates');
      button('Try again').click();
    }
    await until(() => socket, 'Listener did not join the recipient room');
  }
  async function close() {
    screen?.unmount();
    screen = undefined;
    await client?.disconnectWebSocket();
    socket = undefined;
  }
  async function send() {
    if (name === 'legacy-beef') {
      const token = await payer.createPaymentToken({ recipient, amount });
      token.transaction = sender.state.original.toBEEF();
      await payer.sendMessage({ recipient, messageBox: 'payment_inbox', maximumPayment: 0,
        body: JSON.stringify(token) }, box.host);
    } else await payer.sendPayment({ recipient, amount }, box.host);
    notice = structuredClone(box.rows.at(-1));
    assert.equal(notice.recipient, recipient);
    assert.ok(notice.messageId);
    assert.ok(JSON.parse(notice.body).encryptedMessage);
    record.original = sender.state.original.id('hex') + ':0';
  }
  async function otherPayment() {
    alternate = wallet(party(610 + repetition));
    const client = new Sender({ walletClient: alternate, messageBoxHost: box.host, currentNetwork: async () => 'test' });
    client.queryAdvertisements = async () => [];
    await client.sendPayment({ recipient, amount }, box.host);
    record.alternate = alternate.state.original.id('hex') + ':0';
  }
  async function push() {
    const before = decryptions;
    await socket.emit('sendMessage-' + room, notice);
    await until(() => decryptions > before, 'No recipient decryption on live delivery');
  }
  const ready = async (target = 1) => {
    await until(() => screen.events.filter(x => x === 'payments.inbox_loaded').length >= target,
      'List did not finish');
    await wait(40);
  };
  async function accept() {
    await until(() => button('Accept') && rows().length === 1, 'Missing original payment');
    assert.ok(rows()[0].textContent.includes(identity(alice)));
    button('Accept').click();
    await until(() => screen.events.includes('accepted') || screen.events.includes('failed'), 'No acceptance result');
    if (name === 'changed-after-review') {
      assert.equal(attempts, 0, 'A different payment was submitted after review');
      assert.equal(ledger.length, 0);
      assert.equal(box.acks.length, 0);
      assert.ok(screen.events.includes('failed'));
      assert.equal(rows().length, 1);
      return;
    }
    assert.ok(screen.events.includes('accepted'), 'Credit was not confirmed in the application');
    await until(() => rows().length === 0, 'Credited row remained actionable');
    assert.equal(ledger.length, record.alternate ? 2 : 1, 'Expected one independently verified credit per payment');
    assert.equal(ledger.at(-1).txid + ':' + ledger.at(-1).outputIndex, record.original);
  }
  try {
    localStorage.clear();
    const retry = name.startsWith('retry-');
    const delayed = name.startsWith('late-') || retry;
    const same = name.endsWith('-same') || name.endsWith('-accepted');
    const distinct = name.endsWith('-other');
    const expected = distinct || name === 'reused-id' ? 2 : 1;
    if (delayed) {
      if (same) await send();
      if (distinct) await otherPayment();
      let count = 0;
      box.listFault = (res, messages) => {
        if (++count === 1 && retry) return res.status(503).json({ status: 'error' });
        delete box.listFault;
        release = () => name === 'retry-fail' ? res.status(503).json({ status: 'error' }) :
          res.json({ status: 'success', messages, hasMore: false });
      };
      await open();
      if (retry) {
        await until(() => button('Try again') || empty(), 'No failed-read recovery');
        assert.ok(button('Try again') && !empty(), 'Unavailable inbox must offer retry without claiming empty');
        button('Try again').click();
      }
      await until(() => release, 'Missing delayed request');
      if (!same) await send();
      await push();
      await until(() => rows().length === 1, 'Missing live arrival during list');
      if (name.endsWith('-accepted')) await accept();
      release();
      if (name === 'retry-fail') {
        await until(() => button('Try again'), 'No recovery on a second failed read');
      } else await ready();
      if (name.endsWith('-accepted')) {
        assert.equal(rows().length, 0, 'A delayed response restored an accepted row');
      } else {
        assert.equal(rows().length, expected, 'List displaced or duplicated a live arrival');
      }
    } else if (name === 'after-ready') {
      await open();
      await ready();
      assert.ok(empty() && !button('Try again'), 'Expected a successful empty list');
      await send();
      await push();
      await push();
      await wait(60);
      assert.equal(rows().length, 1, 'Repeated notice duplicated an actionable row');
    } else if (['rejoin', 'foreground', 'listener-refused'].includes(name)) {
      await open();
      await ready();
      const reads = screen.events.filter(x => x === 'payments.inbox_loaded').length;
      if (name === 'rejoin') {
        socket.ioSocket.disconnect(true);
        socket = undefined;
      }
      await send();
      if (name === 'rejoin') {
        reconnect();
        await until(() => subscriptions === 2, 'Did not rejoin room');
        await ready(reads + 1);
      } else if (name === 'foreground') {
        document.dispatchEvent(new window.Event('visibilitychange'));
        await ready(reads + 1);
      } else await push();
    } else {
      await send();
      await open();
      await ready();
    }
    if (name === 'changed-after-review') {
      // Bind an already-reviewed row to its original even if the same ID now resolves differently.
      const other = wallet(alice);
      const encoder = new Sender({ walletClient: other, messageBoxHost: box.host, currentNetwork: async () => 'test' });
      const replacement = await encoder.createPaymentToken({ recipient, amount });
      assert.notEqual(other.state.original.id('hex') + ':0', record.original);
      box.rows[0].body = JSON.stringify(replacement);
      await accept();
      return record;
    }
    if (name === 'interrupted-ack') box.loseAck = true;
    if (distinct) {
      assert.ok(button('Accept All (2)'), 'The two originals must be actionable together');
      button('Accept All (2)').click();
      await until(() => screen.events.includes('accepted') || screen.events.includes('failed'), 'Bulk acceptance did not finish');
      await until(() => !rows().length, 'A credited payment remained after bulk acceptance');
      assert.deepEqual(ledger.map(x => x.txid + ':' + x.outputIndex).sort(), [record.original, record.alternate].sort());
    } else if (!name.endsWith('-accepted')) await accept();
    if (name === 'repeated-notice') {
      await push();
      await wait(100);
      assert.equal(rows().length, 0, 'A completed arrival became actionable again');
    }
    await close();
    if (name === 'reused-id') {
      // A later payment can reuse an expired relay ID. The old receipt must not hide it.
      const previous = record.original;
      await send();
      assert.notEqual(record.original, previous);
      record.alternate = previous;
      box.rows[0].messageId = notice.messageId = box.acks[0].id;
      await open();
      await ready();
      assert.equal(rows().length, 1, 'An old receipt hid a different original');
      await accept();
      await close();
    }
    await open();
    await ready();
    assert.equal(rows().length, 0, 'A completed payment reappeared after restart');
    assert.equal(ledger.length, expected);
    assert.equal(attempts, expected);
    assert.equal(sender.state.signed, name === 'reused-id' ? 2 : 1);
    assert.equal(box.calls.filter(x => x.route === '/sendMessage').length, expected);
    assert.equal(box.acks.length, expected);
    assert.ok(box.acks.some(ack => ack.id === notice.messageId));
    assert.equal(box.rows.length, name === 'interrupted-ack' ? 1 : 0);
  } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error;
    record.outcome = 'FAIL';
    record.reason = error.message.split('\n')[0];
  } finally {
    record.observed = { subscriptions, attempts, credits: ledger.map(entry => entry.txid + ':' + entry.outputIndex),
      signatures: sender.state.signed + (alternate?.state.signed ?? 0), retained: box.rows.length,
      requests: box.calls.map(c => c.route), acks: box.acks.map(a => !a.interrupted), rows: rows().length };
    reconnect();
    box.listener.closeAllConnections();
    await close();
    await io.close();
    if (errors.length) throw errors[0];
  }
  return record;
}

try {
  const attempts = [];
  for (const repetition of [1, 2]) {
    for (const name of ['receive', 'retry-arrival', 'repeated-notice', 'interrupted-ack',
      'changed-after-review', 'foreground', 'rejoin', 'listener-refused',
      'late-empty', 'late-same', 'late-other', 'late-accepted', 'retry-same',
      'retry-other', 'retry-accepted', 'retry-fail', 'after-ready', 'reused-id', 'legacy-beef']) {
      const row = await exercise(name, repetition);
      console.log(row.name, row.outcome, row.reason ?? '');
      attempts.push(row);
    }
  }
  const drivers = Object.fromEntries(['run.mjs', 'ui.mjs', 'relay.mjs', 'package-lock.json', '../peerpay-notice/fixture.mjs',
    '../peerpay-notice/relay.mjs', '../peerpay-notice/package-lock.json'].map(path =>
      [path, digest(readFileSync(new URL(path, import.meta.url)))]));
  writeFileSync(output, JSON.stringify({ claim: 'LAB_SELF_TEST_ONLY', schema: 'tpnil-peerpay-inbox@1',
    serverIdGate: stack, node: process.version, versions: app.versions, integrity: app.integrity,
    sources: app.hashes, drivers,
    attempts, attemptsSha256: hashJson(attempts) }, null, 2) + '\n', { flag: 'wx' });
} finally {
  app.close();
}
