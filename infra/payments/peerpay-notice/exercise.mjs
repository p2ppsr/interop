// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Real parsers and signature checks, isolated ledgers.
import assert from 'node:assert/strict';
import { AuthFetch, Transaction } from '@bsv/sdk';
import { wallet, party, identity, amount, probe, checkSpend, journal } from './fixture.mjs';
import { relay } from './relay.mjs';

const inbox = 'payment_inbox';
const intentId = 'wallet-payment-v1-b02dab52-a164-4a0b-b1c1-fbf2f8dd421b';

export async function exercise({ PeerPayClient }, binary, validate, repetition) {
  const alice = party(200 + repetition), bob = party(300 + repetition), third = party(400 + repetition);
  const sender = identity(alice), recipient = identity(bob);
  const fromRust = probe(binary, 'build', alice, recipient);
  const body = fromRust.request.message.body;
  const bare = JSON.parse(body);
  const rust = (mode, wire, key = bob) => probe(binary, mode, key, sender, wire);
  const attempts = [];
  async function cell(name, run) {
    const box = await relay(validate);
    const payer = wallet(alice), payee = wallet(bob);
    const client = (account, host = box.host) => {
      const p = new PeerPayClient({ walletClient: account, messageBoxHost: host, currentNetwork: async () => 'test' });
      // Only explicitly controlled services can appear in this fixture.
      p.queryAdvertisements = async () => [];
      return p;
    };
    const post = async request => {
      const result = await new AuthFetch(payer).fetch(box.host + '/sendMessage', {
        method: 'POST', body: JSON.stringify(request), headers: { 'Content-Type': 'application/json' }
      });
      assert.equal(result.headers.get('x-bsv-auth-identity-key'), box.publicKey);
      return { status: result.status, payload: await result.json() };
    };
    const row = { name, repetition, outcome: 'PASS' };
    try {
      await run({ box, payer, payee, client, post, row });
    } catch (err) {
      if (!(err instanceof assert.AssertionError)) throw err;
      row.outcome = 'FAIL';
      row.reason = err.message.split('\n')[0].slice(0, 140);
    } finally {
      row.observed = {
        requests: box.calls.map(call => call.route), writes: payer.state.created,
        signatures: payer.state.signed, credits: payee.state.credits.length,
        acknowledgments: box.acks.map(a => a.interrupted ? 'interrupted' : 'confirmed')
      };
      attempts.push(row);
      await box.close();
    }
  }

  const rustCredit = (credit, original, outputIndex) => {
    assert.ok(credit, 'Rust did not recover a usable payment');
    assert.equal(credit.txid, original.id('hex'));
    assert.equal(credit.outputIndex, outputIndex);
    assert.equal(credit.amount, amount);
    checkSpend(Transaction.fromHex(credit.child), original, outputIndex);
  };
  await cell('rust-local-control', async () => {
    assert.equal(fromRust.atLimit, true);
    assert.equal(fromRust.aboveLimit, false);
    const tx = Transaction.fromAtomicBEEF([...Buffer.from(bare.transaction, 'base64')]);
    checkSpend(tx, tx.inputs[0].sourceTransaction, 0);
    rustCredit(rust('read', body), tx, 1);
    const sealed = probe(binary, 'seal', alice, recipient, body);
    rustCredit(rust('read', sealed), tx, 1);
    assert.equal(rust('bridge', JSON.stringify(fromRust.encrypted), third), null);
    assert.equal(rust('bridge', body), null, 'No unencrypted fallback');
    rustCredit(rust('bridge', JSON.stringify(fromRust.encrypted)), tx, 1);
  });
  for (const test of ['ts-local-control', 'ts-rust-original', 'ts-rust-brc2-control']) {
    await cell(test, async ({ box, payer, payee, client, row }) => {
      await client(payer).sendPayment({ recipient, amount }, box.host);
      assert.equal(payer.state.signed, 1);
      assert.equal(box.rows.length, 1);
      const message = box.rows[0];
      assert.equal(message.sender, sender);
      assert.equal(message.recipient, recipient);
      assert.equal(message.messageBox, inbox);
      assert.deepEqual(Object.keys(JSON.parse(message.body)), ['encryptedMessage']);
      row.output = payer.state.original.id('hex') + ':0';
      if (test === 'ts-local-control') {
        const receiver = client(payee);
        const payments = await receiver.listIncomingPayments(box.host);
        assert.equal(payments.length, 1);
        await receiver.acceptPayment(payments[0]);
        assert.equal(payee.state.credits[0].txid, payer.state.original.id('hex'));
        assert.equal(box.rows.length, 0);
      } else {
        // Authenticate both sides independently of the Rust envelope probe.
        const response = await new AuthFetch(payee).fetch(box.host + '/listMessages', {
          method: 'POST', body: JSON.stringify({ messageBox: inbox }), headers: { 'Content-Type': 'application/json' }
        });
        assert.equal(response.headers.get('x-bsv-auth-identity-key'), box.publicKey);
        const { messages } = await response.json();
        assert.deepEqual(messages, [message]);
        const wire = messages[0].body;
        const mode = test === 'ts-rust-original' ? 'read' : 'bridge';
        const credit = rust(mode, wire);
        if (mode === 'bridge') {
          // Isolate inner-body compatibility from the recipient's normal envelope selection.
          const { plaintext } = await payee.decrypt({
            protocolID: [1, 'messagebox'], keyID: '1', counterparty: sender,
            ciphertext: [...Buffer.from(JSON.parse(wire).encryptedMessage, 'base64')]
          });
          const decoded = rust('read', Buffer.from(plaintext).toString('utf8'));
          row.innerBodyParsed = decoded !== null;
          if (decoded) rustCredit(decoded, payer.state.original, 0);
          assert.equal(Boolean(credit), row.innerBodyParsed);
        }
        rustCredit(credit, payer.state.original, 0);
        row.rustChildVerified = true;
      }
    });
  }
  await cell('rust-ts-original-request', async ({ box, post, row }) => {
    // Rust serialization, SDK-authenticated post, exact TS ID gate.
    const primary = await post(fromRust.primary);
    row.primary = { status: primary.status, code: primary.payload.code ?? null };
    assert.deepEqual(row.primary, { status: 400, code: 'ERR_MESSAGEID_REQUIRED' });
    // Force the secondary call to isolate both responses even if the first fails.
    const reply = await post(fromRust.request);
    row.http = reply.status;
    row.code = reply.payload.code ?? null;
    assert.equal(reply.status, 200, 'Relay rejected the unmodified Rust request');
    assert.equal(box.rows.length, 1);
  });
  const deliver = wire => ({ message: { ...fromRust.request.message, messageId: intentId, body: wire } });
  for (const test of ['rust-ts-id-control', 'rust-ts-brc2-control', 'ts-legacy-nested-control']) {
    await cell(test, async ({ box, payee, client, post, row }) => {
      let wire = test === 'rust-ts-brc2-control' ? JSON.stringify(fromRust.encrypted) : body;
      if (test === 'ts-legacy-nested-control') {
        const { derivationPrefix, derivationSuffix, ...token } = bare;
        wire = JSON.stringify({ ...token, customInstructions: { derivationPrefix, derivationSuffix } });
      }
      assert.equal((await post(deliver(wire))).status, 200);
      assert.equal(box.rows[0].sender, sender);
      const receiver = client(payee);
      const payments = await receiver.listIncomingPayments(box.host);
      assert.equal(payments.length, 1, 'TS did not list the Rust payment');
      assert.equal(payments[0].sender, sender);
      assert.equal(payments[0].token.outputIndex, 1);
      await receiver.acceptPayment(payments[0]);
      assert.deepEqual(payee.state.credits, [{ sender, recipient, network: 'test', amount, txid: fromRust.txid, outputIndex: 1 }]);
      assert.equal(box.rows.length, 0);
      row.output = fromRust.txid + ':1';
    });
  }

  const { derivationPrefix, derivationSuffix } = bare;
  const nested = { ...bare, customInstructions: { derivationPrefix, derivationSuffix } };
  for (const [variant, token] of Object.entries({
    'conflicting-instructions': { ...nested, derivationSuffix: 'YQ==' },
    'partial-instructions': { ...nested, derivationPrefix: undefined },
    'wrong-output': { ...nested, outputIndex: 0 },
    'wrong-amount': { ...nested, amount: amount + 1 },
    'wrong-sender': { ...nested, sender: identity(third) },
    'wrong-key': { ...nested, derivationPrefix: 'YQ==', customInstructions: { derivationPrefix: 'YQ==', derivationSuffix } }
  })) {
    await cell(variant, async ({ box, payee, client, post, row }) => {
      assert.equal((await post(deliver(JSON.stringify(token)))).status, 200);
      const receiver = client(payee);
      const payments = await receiver.listIncomingPayments(box.host);
      row.listed = payments.length;
      if (payments.length > 0) {
        await assert.rejects(receiver.acceptPayment(payments[0]), undefined, 'Recipient accepted conflicting metadata');
      }
      assert.equal(payee.state.attempted, 0, 'Invalid notice reached wallet internalization');
      assert.equal(payee.state.credits.length, 0, 'Invalid notice caused wallet credit');
      assert.equal(box.acks.length, 0, 'Invalid notice was acknowledged');
      assert.equal(box.rows.length, 1);
    });
  }
  await cell('changed-after-list', async ({ box, payee, client, post }) => {
    assert.equal((await post(deliver(JSON.stringify(nested)))).status, 200);
    const receiver = client(payee);
    const [listed] = await receiver.listIncomingPayments(box.host);
    assert.ok(listed);
    // Same sender and ID, another valid payment. The UI reviewed only the first one.
    const other = wallet(alice);
    const replacement = await client(other).createPaymentToken({ recipient, amount });
    assert.notEqual(other.state.original.id('hex'), fromRust.txid);
    box.rows[0].body = JSON.stringify(replacement);
    await assert.rejects(receiver.acceptPayment(listed), undefined, 'Accepted a different original after review');
    assert.equal(payee.state.attempted, 0);
    assert.equal(box.acks.length, 0);
  });
  await cell('bind-origin', async ({ box, payer, payee, client, row }) => {
    const home = await relay(validate);
    try {
      await client(payer).sendPayment({ recipient, amount }, box.host);
      const receiver = client(payee, home.host);
      const [listed] = await receiver.listIncomingPayments(box.host);
      assert.ok(listed);
      await assert.doesNotReject(receiver.acceptPayment({ ...listed }), 'Could not accept on the original relay');
      assert.equal(box.rows.length, 0);
      assert.equal(box.acks.length, 1);
      assert.equal(payee.state.credits.length, 1);
      assert.equal(home.calls.length, 0, 'Another host received an inbox request');
    } finally {
      row.otherHostRequests = home.calls.map(r => r.route);
      await home.close();
    }
  });
  for (const variant of ['no-route', 'conflicting-routes', 'unequal-fees']) {
    await cell(variant, async ({ box, payer, client, row }) => {
      const alt = await relay(validate, { recipientFee: 5, deliveryFee: 2 });
      try {
        const payerClient = client(payer);
        if (!payerClient.preflightPayment) {
          row.outcome = 'BLOCKED';
          row.reason = 'No preflight method';
          return;
        }
        const check = host => payerClient.preflightPayment(recipient, host);
        if (variant === 'unequal-fees') {
          assert.equal(await check(box.host), box.host);
          await assert.rejects(check(alt.host), undefined, 'Accepted a paid relay');
          assert.equal(box.quotes[0]?.messageBox, inbox);
          assert.equal(alt.quotes[0]?.messageBox, inbox);
          assert.equal(alt.quotes[0]?.recipient, recipient);
        } else {
          if (variant === 'conflicting-routes') {
            payerClient.queryAdvertisements = async () => [box, alt].map(({ host }) => ({ host, identityKey: recipient }));
          }
          await assert.rejects(check(), undefined, 'Unresolved route returned a host');
          assert.equal(box.calls.length + alt.calls.length, 0, 'Queried a relay before resolving ambiguity');
        }
        assert.equal(payer.state.created, 0);
        assert.equal(box.rows.length + alt.rows.length, 0);
      } finally {
        row.otherHostRequests = alt.calls.map(r => r.route);
        await alt.close();
      }
    });
  }
  await cell('wrong-recipient-and-corrupt-envelope', async ({ box, payer, client }) => {
    await client(payer).sendPayment({ recipient, amount }, box.host);
    const [message] = box.rows;
    assert.equal((await client(wallet(third)).listIncomingPayments(box.host)).length, 0);
    const envelope = JSON.parse(message.body);
    const bytes = Buffer.from(envelope.encryptedMessage, 'base64');
    bytes[bytes.length - 1] ^= 1;
    message.body = JSON.stringify({ encryptedMessage: bytes.toString('base64') });
    assert.equal(rust('bridge', message.body), null);
    assert.equal((await client(wallet(bob)).listIncomingPayments(box.host)).length, 0);
    assert.equal(box.acks.length, 0);
  });
  await cell('fee-change-after-preflight', async ({ box, payer, client, row }) => {
    const origin = client(payer);
    if (!origin.preflightPayment) {
      row.outcome = 'BLOCKED';
      row.reason = 'No preflight method';
      return;
    }
    const host = await origin.preflightPayment(recipient, box.host);
    const intent = { host, sender, recipient, amount, network: 'test', id: intentId };
    const saved = journal();
    await origin.prepareRecoverablePayment(intent, saved);
    box.fees = { recipientFee: 0, deliveryFee: 3 };
    await assert.rejects(client(payer).deliverRecoverablePayment(intent, saved));
    assert.equal(box.quotes.length, 2, 'Delivery did not recheck the fee');
    assert.equal(box.calls.some(call => call.route === '/sendMessage'), false, 'Posted despite fee increase');
    assert.equal(box.rows.length, 0);
    assert.equal(payer.state.signed, 1);
    assert.equal(saved.load(intent.id).txid, payer.state.original.id('hex'));
    box.fees.deliveryFee = 0;
    await client(payer).deliverRecoverablePayment(intent, saved);
    assert.equal(box.rows.length, 1);
    assert.equal(box.rows[0].messageId, intent.id);
    assert.equal(payer.state.created, 1, 'Recovery created another payment');
    assert.equal(payer.state.signed, 1);
  });
  await cell('delivery-refused', async ({ box, payer, client }) => {
    const intent = { host: box.host, sender, recipient, amount, network: 'test', id: intentId };
    const saved = journal();
    await client(payer).prepareRecoverablePayment(intent, saved);
    box.refusePost = true;
    await assert.rejects(client(payer).deliverRecoverablePayment(intent, saved), /403/);
    assert.equal(box.rows.length, 0);
    assert.equal(payer.state.created, 1);
    assert.equal(payer.state.signed, 1);
    assert.equal(await client(payer).verifyPaymentReceipt(intent, saved), false);
    assert.equal(saved.load(intent.id).txid, payer.state.original.id('hex'));
    box.refusePost = false;
    await client(payer).deliverRecoverablePayment(intent, saved);
    assert.equal(box.rows.length, 1);
    assert.equal(box.rows[0].messageId, intent.id);
    assert.equal(payer.state.created, 1);
    assert.equal(payer.state.signed, 1);
  });
  await cell('interrupted-ack-and-restart', async ({ box, payer, payee, client, row }) => {
    const senderClient = client(payer);
    const host = senderClient.preflightPayment
      ? await senderClient.preflightPayment(recipient, box.host) : box.host;
    const intent = { host, sender, recipient, amount, network: 'test', id: intentId };
    const saved = journal();
    const retained = await senderClient.prepareRecoverablePayment(intent, saved);
    const original = payer.state.original;
    assert.equal(original.id('hex'), retained.txid);
    row.output = retained.txid + ':' + retained.outputIndex;
    box.loseReply = true;
    await assert.rejects(client(payer).deliverRecoverablePayment(intent, saved));
    assert.equal(box.rows.length, 1);
    assert.equal(box.rows[0].messageId, intent.id);
    await assert.rejects(client(payer).deliverRecoverablePayment(intent, saved), /ERR_DUPLICATE_MESSAGE/);
    assert.equal(await client(payer).verifyPaymentReceipt(intent, saved), false);
    assert.equal(box.rows.length, 1);
    const ledger = payee.state.credits;
    const receipts = new Map();
    const accept = account => client(account).acceptPaymentWithReceipt(intent.id, 'test', host,
      async () => structuredClone(ledger), {
        load: async key => structuredClone(receipts.get(key.messageId)),
        save: async receipt => receipts.set(receipt.messageId, structuredClone(receipt))
      });
    box.loseAck = true;
    const first = await accept(payee);
    assert.equal(first.acknowledged, false);
    assert.equal(first.receiptSent, true);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].txid, retained.txid);
    assert.equal(await client(payer).verifyPaymentReceipt(intent, saved), true);
    const second = await accept(wallet(bob, ledger));
    assert.equal(second.acknowledged, true);
    assert.deepEqual(second.credit, first.credit);
    assert.deepEqual(box.acks.map(a => a.interrupted), [true, false]);
    assert.equal(ledger.length, 1, 'A new wallet instance repeated the internalization');
    assert.equal(box.rows.filter(r => r.messageBox === inbox).length, 0);
    assert.equal(box.rows.length, 1, 'Expected just one signed receipt');
    assert.equal(payer.state.signed, 1);
    assert.equal(payer.state.created, 1);
  });
  return attempts;
}
