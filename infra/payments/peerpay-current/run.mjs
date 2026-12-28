// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Separate pinned peer, preserving the earlier baseline unchanged.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { digest, hashJson } from '../../../src/json.mjs';

const [stackDir, frontend, binary, output] = process.argv.slice(2);
assert.ok(output, 'Usage: node run.mjs STACK FRONTEND PROBE OUTPUT.json');
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port);
  return nativeFetch(input, { ...options, redirect: 'error' });
};
const { wallet, checkSpend, identity, party, probe, amount } = await import('../peerpay-notice/fixture.mjs');
const { idValidator, stack, relay } = await import('../peerpay-notice/relay.mjs');
const validate = await idValidator(stackDir);
const dependency = createRequire(resolve(frontend, 'package.json'));
const { PeerPayClient } = dependency('@bsv/message-box-client');
const { AuthFetch, Transaction } = dependency('@bsv/sdk');
const { packages } = JSON.parse(readFileSync(resolve(frontend, 'package-lock.json')));
const artifacts = Object.fromEntries(['@bsv/message-box-client', '@bsv/sdk'].map(name => {
  const { version, integrity } = packages['node_modules/' + name];
  assert.ok(integrity);
  assert.equal(version, JSON.parse(readFileSync(resolve(frontend, 'node_modules', name, 'package.json'))).version);
  return [name, { version, integrity }];
}));

async function exercise(direction, repetition) {
  const alice = party(200 + repetition), bob = party(300 + repetition);
  const sender = identity(alice), recipient = identity(bob);
  const payer = wallet(alice), payee = wallet(bob);
  const box = await relay(validate);
  const client = user => {
    const api = new PeerPayClient({ walletClient: user, messageBoxHost: box.host, currentNetwork: async () => 'test' });
    api.queryAdvertisements = async () => [];
    return api;
  };
  const row = { direction, repetition, outcome: 'PASS' };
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
      assert.ok(credit, 'No Rust payment');
      row.original = payer.state.original.id('hex') + ':0';
      assert.equal(credit.txid + ':' + credit.outputIndex, row.original);
      assert.equal(credit.amount, amount);
      checkSpend(Transaction.fromHex(credit.child), payer.state.original, 0);
      row.verifiedSpend = true;
    } else {
      const { request, txid } = probe(binary, 'build', alice, recipient);
      assert.equal(request.message.recipient, recipient);
      assert.equal(request.message.messageBox, 'payment_inbox');
      assert.ok(JSON.parse(request.message.body).encryptedMessage);
      row.original = txid + ':1';
      row.vendorId = Boolean(request.message.messageId);
      if (direction === 'rust-ts-id-control') {
        request.message.messageId = 'payment-' + txid + '-1';
      }
      const reply = await new AuthFetch(payer).fetch(box.host + '/sendMessage', {
        method: 'POST', body: JSON.stringify(request), headers: { 'Content-Type': 'application/json' }
      });
      assert.equal(reply.headers.get('x-bsv-auth-identity-key'), box.publicKey);
      row.http = reply.status;
      if (!reply.ok) {
        row.outcome = 'FAIL';
        row.code = (await reply.json()).code;
      } else {
        const api = client(payee);
        const payments = await api.listIncomingPayments(box.host);
        assert.equal(payments.length, 1);
        await api.acceptPayment(payments[0]);
        assert.deepEqual(payee.state.credits, [{ sender, recipient, network: 'test', amount, txid, outputIndex: 1 }]);
        assert.equal(box.rows.length, 0);
        assert.equal(box.acks.length, 1);
        row.verifiedSpend = true;
      }
    }
  } finally {
    row.routes = box.calls.map(c => c.route);
    await box.close();
  }
  return row;
}
const attempts = [];
for (const repetition of [1, 2]) {
  for (const direction of ['ts-rust', 'rust-ts', 'rust-ts-id-control']) {
    const row = await exercise(direction, repetition);
    console.log(direction, row.outcome, row.code ?? '');
    attempts.push(row);
  }
}
const driver = Object.fromEntries(['run.mjs', 'prepare.sh', 'Cargo.lock', '../peerpay-notice/relay.mjs',
  '../peerpay-notice/fixture.mjs', '../peerpay-notice/peerpay.rs', '../peerpay-notice/package-lock.json']
  .map(path => [path, digest(readFileSync(new URL(path, import.meta.url)))]));
writeFileSync(output, JSON.stringify({ claim: 'LAB_SELF_TEST_ONLY', schema: 'tpnil-peerpay-current@1',
  serverIdGate: stack, handcash: 'b3198c062b52daa92e96bfe62f04acf3bc650004', node: process.version,
  probeSha256: digest(readFileSync(binary)), artifacts, driver, attempts, attemptsSha256: hashJson(attempts)
}, null, 2) + '\n', { flag: 'wx' });
for (const row of attempts) {
  if (row.direction === 'rust-ts') {
    assert.equal(row.http, 400);
    assert.equal(row.code, 'ERR_MESSAGEID_REQUIRED');
  } else assert.equal(row.outcome, 'PASS');
}
