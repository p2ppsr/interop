// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. A loopback ledger of authenticated requests, never a public relay.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import express from 'express';
import { CompletedProtoWallet, PrivateKey } from '@bsv/sdk';
import { createAuthMiddleware } from '@bsv/auth-express-middleware';

export const stack = '7adb874651059388195df550611fa05f13d1a674';

// Execute the pinned ID check unchanged, including its canonical field rules.
// Quoting, retention and fault injection below belong to the lab.
export async function idValidator(repo) {
  const lines = (file, start, end) => execFileSync('git', ['-C', repo, 'show',
    stack + ':infra/message-box-server/src/' + file + '.ts'], { encoding: 'utf8' })
    .split('\n').slice(start - 1, end).join('\n');
  const route = (a, b) => lines('routes/sendMessage', a, b);
  const source = stripTypeScriptTypes([
    lines('security/messageFields', 3, 30), route(408, 422), route(531, 559),
    'export { normalizeMessageIds }'
  ].join('\n'));
  return (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).normalizeMessageIds;
}

export async function relay(validate, fees = { recipientFee: 0, deliveryFee: 0 }) {
  const app = express();
  const wallet = new CompletedProtoWallet(PrivateKey.fromRandom());
  const { publicKey } = await wallet.getPublicKey({ identityKey: true });
  const state = { rows: [], acks: [], quotes: [], calls: [], loseAck: false, fees, publicKey };
  app.use(express.json({ limit: '2mb' }));
  app.use(createAuthMiddleware({ allowUnauthenticated: false, wallet }));
  app.use((req, res, next) => {
    if (!/^(02|03)[a-f0-9]{64}$/.test(req.auth?.identityKey)) return res.sendStatus(403);
    state.calls.push({ identity: req.auth.identityKey, route: req.path });
    next();
  });
  app.get('/permissions/quote', (req, res) => {
    state.quotes.push({ ...req.query, ...state.fees, sender: req.auth.identityKey });
    res.json({ status: 'success', quote: state.fees });
  });
  app.post('/sendMessage', (req, res) => {
    const { message } = req.body;
    const { recipient, messageId } = message;
    const check = validate(message, [recipient]);
    if (check.httpStatus) return res.status(check.httpStatus).json(check.payload);
    if (state.refusePost) return res.status(403).json({ status: 'error', code: 'ERR_BLOCKED' });
    if (state.fees.recipientFee || state.fees.deliveryFee) {
      return res.status(400).json({ status: 'error', code: 'ERR_MISSING_PAYMENT_TX' });
    }
    if (state.rows.some(row => row.messageId === messageId)) {
      return res.status(409).json({ status: 'error', code: 'ERR_DUPLICATE_MESSAGE' });
    }
    state.rows.push({ ...message, sender: req.auth.identityKey });
    if (state.loseReply) {
      state.loseReply = false;
      return res.status(503).json({ status: 'error', code: 'ERR_REPLY_INTERRUPTED' });
    }
    res.json({ status: 'success', results: [{ recipient, messageId }] });
  });
  app.post('/listMessages', (req, res) => {
    const { messageBox, messageId } = req.body;
    const messages = state.rows.filter(row => row.recipient === req.auth.identityKey &&
      row.messageBox === messageBox && (!messageId || row.messageId === messageId));
    res.json({ status: 'success', messages, hasMore: false });
  });
  app.post('/acknowledgeMessage', (req, res) => {
    const { messageIds } = req.body;
    const at = state.rows.findIndex(row => row.recipient === req.auth.identityKey && row.messageId === messageIds[0]);
    if (at < 0) return res.sendStatus(404);
    state.acks.push({ id: messageIds[0], interrupted: state.loseAck });
    if (state.loseAck) {
      state.loseAck = false;
      return res.status(503).json({ status: 'error' });
    }
    state.rows.splice(at, 1);
    res.json({ status: 'success' });
  });
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { address, port } = listener.address();
  assert.equal(address, '127.0.0.1');
  state.host = 'http://' + address + ':' + port;
  state.close = async () => {
    const closing = once(listener, 'close');
    listener.close();
    listener.closeAllConnections();
    await closing;
  };
  return state;
}
