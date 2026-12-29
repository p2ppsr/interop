// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. The Rust sender never supplies a private wallet or actual funds.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { digest } from '../../../../src/json.mjs';
import { profiles, receipt, verify } from './verify.mjs';

const [stackDir, frontend, binaries, output] = process.argv.slice(2);
assert.ok(output, 'Expected STACK FRONTEND PROBES OUTPUT.json');
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port);
  return nativeFetch(input, { ...options, redirect: 'error' });
};
const { wallet, checkSpend, identity, party, probe, amount } = await import('../../peerpay-notice/fixture.mjs');
const { idValidator, stack, relay } = await import('../../peerpay-notice/relay.mjs');
const latest = '7e5491a0fcff024db536de81f0f179812e28352e';
for (const path of ['routes/sendMessage', 'security/messageFields']) {
  const read = commit => execFileSync('git', ['-C', stackDir, 'show',
    commit + ':infra/message-box-server/src/' + path + '.ts']);
  assert.ok(read(stack).equals(read(latest)), 'Requalify message ID validation');
}
const validate = await idValidator(stackDir);
const dependency = createRequire(resolve(frontend, 'package.json'));
const { PeerPayClient } = dependency('@bsv/message-box-client');
const { AuthFetch, Transaction } = dependency('@bsv/sdk');
const { packages } = JSON.parse(readFileSync(resolve(frontend, 'package-lock.json')));
const artifacts = Object.fromEntries(['@bsv/message-box-client', '@bsv/sdk'].map(name => {
  const { version, integrity } = packages['node_modules/' + name];
  assert.equal(version, JSON.parse(readFileSync(resolve(frontend, 'node_modules', name, 'package.json'))).version);
  return [name, { version, integrity }];
}));

async function exercise(binary, profile, repetition, direction) {
  const alice = party(200 + repetition), bob = party(300 + repetition);
  const sender = identity(alice), recipient = identity(bob);
  const payer = wallet(alice), payee = wallet(bob);
  const box = await relay(validate);
  const client = user => {
    const api = new PeerPayClient({ walletClient: user, messageBoxHost: box.host, currentNetwork: async () => 'test' });
    api.queryAdvertisements = async () => [];
    return api;
  };
  const row = { profile, repetition, direction };
  try {
    if (direction === 'ts-rust') {
      await client(payer).sendPayment({ recipient, amount }, box.host);
      assert.equal(box.rows.length, 1);
      const [message] = box.rows;
      assert.equal(message.sender, sender);
      assert.equal(message.recipient, recipient);
      assert.equal(message.messageBox, 'payment_inbox');
      assert.ok(message.messageId);
      const credit = probe(binary, 'read', bob, sender, message.body);
      assert.equal(credit.txid, payer.state.original.id('hex'));
      assert.equal(credit.amount, amount);
      checkSpend(Transaction.fromHex(credit.child), payer.state.original, 0);
      return { ...row, outputIndex: credit.outputIndex, verifiedSpend: true, outcome: 'PASS' };
    }

    const { txid, primary, lean, payment, retry } = probe(binary, 'build', alice, recipient);
    row.original = txid + ':1';
    const post = async packet => {
      const reply = await new AuthFetch(payer).fetch(box.host + '/sendMessage', {
        method: 'POST', body: JSON.stringify(packet), headers: { 'Content-Type': 'application/json' }
      });
      assert.equal(reply.headers.get('x-bsv-auth-identity-key'), box.publicKey);
      if (reply.ok) return reply.status;
      const { code } = await reply.json();
      // Only the ID check comes from the TS route. The lab simulates duplicate and interrupted replies.
      assert.equal(reply.status, { ERR_MESSAGEID_REQUIRED: 400, ERR_DUPLICATE_MESSAGE: 409, ERR_REPLY_INTERRUPTED: 503 }[code]);
      return code;
    };
    assert.equal(primary.message.messageBox, 'inbox');
    assert.equal(payment.message.messageBox, 'payment_inbox');
    assert.ok(JSON.parse(payment.message.body).encryptedMessage);
    for (const [first, next] of [[primary, lean], [payment, retry]]) {
      const { messageBox, messageId } = first.message;
      assert.equal(first.message.recipient, recipient);
      assert.equal(next.message.recipient, recipient);
      assert.equal(next.message.messageBox, messageBox);
      assert.notEqual(first.message.body, next.message.body);
      if (profile === 'repair') {
        const expected = digest(JSON.stringify(['peerpay-notice-v1', sender, recipient, txid, 1, messageBox]));
        assert.equal(messageId, expected);
        assert.equal(next.message.messageId, expected);
      } else {
        assert.equal(messageId, undefined);
        assert.equal(next.message.messageId, undefined);
      }
    }
    if (direction === 'id-control') {
      if (profile === 'baseline') payment.message.messageId = 'control-' + txid;
      else delete payment.message.messageId;
    }
    if (direction === 'rust-ts') {
      row.primary = await post(primary);
      if (profile === 'repair') {
        const credit = probe(binary, 'read', bob, sender, primary.message.body);
        assert.equal(credit.txid, txid);
        assert.equal(credit.outputIndex, 1);
        assert.equal(credit.amount, amount);
        row.slimRetry = await post(lean);
        // The lab stores the first secondary before hiding its reply.
        box.loseReply = true;
        row.lostReply = await post(payment);
        row.payment = await post(retry);
      } else row.payment = await post(payment);
    } else row.payment = await post(payment);

    const api = client(payee);
    const pending = await api.listIncomingPayments(box.host);
    if (pending.length) {
      assert.equal(pending.length, 1);
      await api.acceptPayment(pending[0]);
      assert.deepEqual(payee.state.credits, [{ sender, recipient, network: 'test', amount, txid, outputIndex: 1 }]);
      assert.deepEqual(box.acks.map(a => a.id), [payment.message.messageId]);
      assert.equal((await api.listIncomingPayments(box.host)).length, 0);
      row.verifiedSpend = true;
    }
    row.credits = payee.state.credits.length;
    row.acknowledgements = box.acks.length;
    row.retained = box.rows.map(m => m.messageBox);
    const expectedDecline = direction === 'id-control' && profile === 'repair';
    row.outcome = row.credits === (expectedDecline ? 0 : 1) ? 'PASS' : 'FAIL';
    return row;
  } finally {
    await box.close();
  }
}

const probes = {}, rows = [];
for (const profile of profiles) {
  const binary = resolve(binaries, profile, 'target/debug/peerpay-notice');
  probes[profile] = digest(readFileSync(binary));
  for (const repetition of [1, 2]) {
    for (const direction of ['ts-rust', 'rust-ts', 'id-control']) {
      rows.push(await exercise(binary, profile, repetition, direction));
    }
  }
  assert.equal(digest(readFileSync(binary)), probes[profile]);
}
const report = receipt({ artifacts, probes, rows, latest, runtime: [process.version, process.platform, process.arch] });
writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(verify(report));
