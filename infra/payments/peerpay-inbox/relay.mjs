// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. A loopback ledger of authenticated requests, never a public relay.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';

// Keep the original historical HTTP control byte-for-byte reproducible.
// This variant also shares one authenticated identity across HTTP and WebSocket.
const lane = createRequire(new URL('../peerpay-notice/package.json', import.meta.url));
const express = lane('express');
const { CompletedProtoWallet, PrivateKey } = lane('@bsv/sdk');
const { createAuthMiddleware } = lane('@bsv/auth-express-middleware');

export async function relay(validate) {
  const app = express();
  const wallet = new CompletedProtoWallet(PrivateKey.fromRandom());
  const { publicKey } = await wallet.getPublicKey({ identityKey: true });
  const state = { rows: [], acks: [], calls: [], loseAck: false, publicKey };
  app.use(express.json({ limit: '2mb' }));
  app.use(createAuthMiddleware({ allowUnauthenticated: false, wallet }));
  app.use((req, res, next) => {
    if (!/^(02|03)[a-f0-9]{64}$/.test(req.auth?.identityKey)) return res.sendStatus(403);
    state.calls.push({ identity: req.auth.identityKey, route: req.path });
    next();
  });
  app.post('/sendMessage', (req, res) => {
    const { message } = req.body;
    const { recipient, messageId } = message;
    const check = validate(message, [recipient]);
    if (check.httpStatus) return res.status(check.httpStatus).json(check.payload);
    if (state.rows.some(row => row.messageId === messageId)) {
      return res.status(409).json({ status: 'error', code: 'ERR_DUPLICATE_MESSAGE' });
    }
    state.rows.push({ ...message, sender: req.auth.identityKey });
    res.json({ status: 'success', results: [{ recipient, messageId }] });
  });
  app.post('/listMessages', (req, res) => {
    const { messageBox, messageId } = req.body;
    const messages = state.rows.filter(row => row.recipient === req.auth.identityKey &&
      row.messageBox === messageBox && (!messageId || row.messageId === messageId));
    const { limit = 100, offset = 0 } = req.body;
    if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) {
      return res.status(400).json({ status: 'error' });
    }
    const slice = messages.slice(offset, offset + limit);
    const nextOffset = offset + slice.length;
    const page = { status: 'success', messages: slice, limit, offset, nextOffset, hasMore: nextOffset < messages.length };
    if (state.listFault) return state.listFault(res, structuredClone(page));
    res.json(page);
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
  state.listener = listener;
  state.serverWallet = wallet;
  state.host = 'http://' + address + ':' + port;
  return state;
}
