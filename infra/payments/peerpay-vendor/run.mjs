// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Separate control for the two retained vendor failures.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, hashJson } from '../../../src/json.mjs';
import { verifyObservation } from '../peerpay-notice/matrix.mjs';

const [stack, binary, tarball, output, extra] = process.argv.slice(2);
assert.ok(output && !extra, 'Usage: node run.mjs STACK REPAIRED_PROBE MESSAGE_CLIENT_TGZ OUTPUT.json');
const baseDir = join(import.meta.dirname, '../peerpay-notice');
const archive = readFileSync(tarball);
const base = ['single-attempt', 'route-check'].map(name =>
  JSON.parse(readFileSync(join(baseDir, 'observations/2026-12-22/' + name + '.json'))))
  .find(run => run.client.sha256 === digest(archive));
assert.ok(base, 'Use an exact provisional TS client from the comparison');
verifyObservation(base);

for (const name of ['fixture.mjs', 'relay.mjs', 'peerpay.rs', 'Cargo.lock', 'package-lock.json']) {
  assert.equal(digest(readFileSync(join(baseDir, name))), base.driver[name]);
}
const nativeFetch = globalThis.fetch;
globalThis.fetch = (target, options) => {
  const url = new URL(target instanceof Request ? target.url : target);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port);
  return nativeFetch(target, { ...options, redirect: 'error' });
};
const { wallet, party, identity, amount, probe, checkSpend } = await import('../peerpay-notice/fixture.mjs');
const { idValidator, relay, stack: gate } = await import('../peerpay-notice/relay.mjs');
assert.equal(gate, base.serverIdGate);
const validate = await idValidator(resolve(stack));
const { AuthFetch, Transaction } = createRequire(join(baseDir, 'package.json'))('@bsv/sdk');
const dir = mkdtempSync(join(baseDir, 'node_modules/vendor-control-'));
const attempts = [];

async function run(PeerPayClient, repetition, direction) {
  const rustSends = direction === 'rust-ts';
  const alice = party(200 + repetition), bob = party(300 + repetition);
  const sender = identity(alice), recipient = identity(bob);
  const payer = wallet(alice), payee = wallet(bob);
  const box = await relay(validate);
  const client = new PeerPayClient({
    walletClient: rustSends ? payee : payer, messageBoxHost: box.host, currentNetwork: async () => 'test'
  });
  client.queryAdvertisements = async () => [];
  const row = { repetition, direction, outcome: 'FAIL' };
  const ask = async (account, endpoint, body) => {
    const response = await new AuthFetch(account).fetch(box.host + endpoint, {
      method: 'POST', allowPayments: false, requireMutualAuth: true, expectedIdentityKey: box.publicKey,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal(response.headers.get('x-bsv-auth-identity-key'), box.publicKey);
    return { status: response.status, reply: await response.json() };
  };
  const rust = (mode, key, peer, wire) => probe(resolve(binary), mode, key, peer, wire);
  try {
    if (rustSends) {
      const outgoing = rust('build', alice, recipient);
      const again = rust('build', alice, recipient);
      const { primary, request, txid } = outgoing;
      assert.deepEqual([outgoing.atLimit, outgoing.aboveLimit, outgoing.absent], [true, false, false]);
      assert.equal(txid, again.txid);
      assert.notEqual(primary.message.messageId, request.message.messageId);
      for (const name of ['primary', 'request']) {
        const packet = outgoing[name];
        assert.equal(packet.message.messageId, again[name].message.messageId);
        assert.equal(packet.message.messageBox, name === 'primary' ? 'inbox' : 'payment_inbox');
        assert.equal(packet.message.recipient, recipient);
        assert.notEqual(packet.message.body, again[name].message.body);
        if (name === 'request') assert.deepEqual(Object.keys(JSON.parse(packet.message.body)), ['encryptedMessage']);
        const accepted = result => rust('accepted', alice, recipient, JSON.stringify({ request: packet, ...result }));
        const ok = await ask(payer, '/sendMessage', packet);
        assert.equal(accepted(ok), true);
        assert.equal(accepted({ status: 200, reply: { status: 'success', results: [] } }), false);
        const other = structuredClone(ok);
        other.reply.results[0].recipient = sender;
        assert.equal(accepted(other), false);
        const duplicate = await ask(payer, '/sendMessage', again[name]);
        assert.equal(duplicate.status, 409);
        assert.equal(accepted(duplicate), false);
      }
      assert.equal(box.rows.length, 2);
      assert.equal(rust('read', bob, sender, primary.message.body).txid, txid);
      const payments = await client.listIncomingPayments(box.host);
      assert.equal(payments.length, 1);
      assert.equal(payments[0].sender, sender);
      await client.acceptPayment(payments[0]);
      assert.deepEqual(payee.state.credits, [{ network: 'test', sender, recipient, txid, amount, outputIndex: 1 }]);
      assert.equal(box.rows.length, 1);
      assert.equal(box.rows[0].messageBox, 'inbox');
      assert.equal(box.acks[0].id, request.message.messageId);
      assert.equal((await client.listIncomingPayments(box.host)).length, 0);
      row.retriedPostsRefused = 2;
      row.primaryRetained = true;
      row.output = txid + ':1';
    } else {
      const host = await client.preflightPayment(recipient, box.host);
      await client.sendPayment({ recipient, amount }, host);
      assert.equal(payer.state.signed, 1);
      const { reply } = await ask(payee, '/listMessages', { messageBox: 'payment_inbox' });
      assert.equal(reply.messages.length, 1);
      const { sender: listed, body, messageId } = reply.messages[0];
      assert.equal(listed, sender);
      const read = wire => rust('read', bob, listed, wire);
      const encrypted = JSON.parse(body);
      assert.deepEqual(Object.keys(encrypted), ['encryptedMessage']);
      assert.equal(rust('read', party(400 + repetition), listed, body), null);
      assert.equal(rust('read', bob, identity(party(500 + repetition)), body), null);
      assert.equal(read(JSON.stringify({ ...encrypted, amount })), null);
      const plain = (await payee.decrypt({
        ciphertext: [...Buffer.from(encrypted.encryptedMessage, 'base64')],
        protocolID: [1, 'messagebox'], keyID: '1', counterparty: sender
      })).plaintext;
      assert.equal(read(Buffer.from(plain).toString('utf8')), null);
      const conflict = JSON.parse(Buffer.from(plain).toString('utf8'));
      conflict.customInstructions.derivationSuffix = 'YQ==';
      const swapped = await payer.encrypt({
        plaintext: [...Buffer.from(JSON.stringify(conflict))],
        protocolID: [1, 'messagebox'], keyID: '1', counterparty: recipient
      });
      assert.equal(read(JSON.stringify({ encryptedMessage: Buffer.from(swapped.ciphertext).toString('base64') })), null);
      const corrupt = Buffer.from(encrypted.encryptedMessage, 'base64');
      corrupt[corrupt.length - 1] ^= 1;
      assert.equal(read(JSON.stringify({ encryptedMessage: corrupt.toString('base64') })), null);
      assert.equal(box.acks.length, 0);
      const credit = read(body);
      assert.equal(credit.txid, payer.state.original.id('hex'));
      assert.equal(credit.outputIndex, 0);
      assert.equal(credit.amount, amount);
      checkSpend(Transaction.fromHex(credit.child), payer.state.original, 0);
      assert.equal((await ask(payee, '/acknowledgeMessage', { messageIds: [messageId] })).status, 200);
      assert.equal(box.rows.length, 0);
      row.rustChildVerified = true;
      row.output = credit.txid + ':0';
    }
    assert.equal(box.acks.length, 1);
    row.outcome = 'PASS';
  } catch (error) {
    row.reason = error.code ?? error.name;
    console.error(error);
  } finally {
    row.acknowledgements = box.acks.length;
    row.requests = box.calls.map(c => c.route);
    row.credits = payee.state.credits.length;
    row.tsSignatures = payer.state.signed;
    attempts.push(row);
    await box.close();
  }
}
try {
  execFileSync('tar', ['-xzf', '-', '--strip-components', '1'], { cwd: dir, input: archive });
  const { PeerPayClient } = await import(pathToFileURL(join(dir, 'dist/mod.js')).href);
  for (const rep of [1, 2]) {
    for (const direction of ['ts-rust', 'rust-ts']) await run(PeerPayClient, rep, direction);
  }
  const result = {
    claim: 'LAB_SELF_TEST_ONLY', profile: 'additional-rust-repair', completed: new Date().toISOString(),
    handcash: base.handcash, serverIdGate: gate, clientSha256: base.client.sha256,
    originalAttemptsSha256: base.attemptsSha256, probeSha256: digest(readFileSync(binary)),
    driver: Object.fromEntries(['payment.rs', 'prepare.sh', 'run.mjs'].map(file =>
      [file, digest(readFileSync(join(import.meta.dirname, file)))])),
    attempts, attemptsSha256: hashJson(attempts)
  };
  writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(attempts.map(({ direction, outcome }) => [direction, outcome]));
  assert.ok(attempts.every(row => row.outcome === 'PASS'));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
