// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. The first POST commits, then its authenticated reply is lost.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, hashJson } from '../../../src/json.mjs';

const [stack, output, tarball, extra] = process.argv.slice(2);
assert.ok(stack && output && !extra, 'Usage: node fallback.mjs STACK OUTPUT.json [LOCAL_PACK.tgz]');
const read = file => readFileSync(join(import.meta.dirname, file));
const original = JSON.parse(read('observations/2026-12-22/' + (tarball ? 'single-attempt' : 'published') + '.json'));
const nativeFetch = globalThis.fetch;
globalThis.fetch = (target, options) => {
  const url = new URL(target instanceof Request ? target.url : target);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port);
  return nativeFetch(target, { ...options, redirect: 'error' });
};
const { wallet, party, identity, amount } = await import('./fixture.mjs');
const { idValidator, relay } = await import('./relay.mjs');
const validate = await idValidator(stack);
const attempts = [];
let dir;
try {
  let entry = '@bsv/message-box-client';
  if (tarball) {
    const pack = readFileSync(tarball);
    assert.equal(digest(pack), original.client.sha256);
    dir = mkdtempSync(join(import.meta.dirname, 'node_modules/fallback-'));
    execFileSync('tar', ['-xzf', '-', '--strip-components', '1'], { cwd: dir, input: pack });
    entry = pathToFileURL(join(dir, 'dist/mod.js')).href;
  } else {
    const pinned = JSON.parse(read('package-lock.json')).packages['node_modules/' + entry];
    assert.equal(pinned.integrity, original.client.integrity);
    assert.equal(JSON.parse(read('node_modules/' + entry + '/package.json')).version, original.client.version);
  }
  const { PeerPayClient } = await import(entry);
  for (const repetition of [1, 2]) {
    const box = await relay(validate);
    try {
      const payer = wallet(party(500 + repetition)), payee = wallet(party(600 + repetition));
      const create = account => new PeerPayClient({
        walletClient: account, messageBoxHost: box.host, currentNetwork: async () => 'test'
      });
      const sender = create(payer);
      let joins = 0;
      sender.joinRoom = async () => { joins++; throw new Error('offline'); };
      box.loseReply = true;
      let problem;
      try {
        await sender.sendLivePayment({ recipient: identity(party(600 + repetition)), amount }, box.host);
      } catch (error) {
        problem = error.message;
      }
      assert.equal(joins, 1);
      assert.equal(payer.state.created, 1);
      assert.equal(payer.state.signed, 1);
      const posts = box.calls.filter(c => c.route === '/sendMessage').length;
      assert.equal(box.rows.length, 1);
      const receiver = create(payee);
      const [payment] = await receiver.listIncomingPayments(box.host);
      await receiver.acceptPayment(payment);
      assert.equal(payee.state.credits.length, 1);
      assert.equal(payee.state.credits[0].txid, payer.state.original.id('hex'));
      assert.equal(box.acks.length, 1);
      assert.equal(box.rows.length, 0);
      const status = /HTTP (\d+)/.exec(problem)?.[1] ?? 'unknown';
      attempts.push({ repetition, joins, posts, status, signatures: payer.state.signed,
        credits: payee.state.credits.length, acknowledgements: box.acks.length,
        outcome: posts === 1 && status === '503' ? 'PASS' : 'FAIL' });
    } finally {
      await box.close();
    }
  }
  const report = { claim: 'LAB_SELF_TEST_ONLY', client: original.client, completed: new Date().toISOString(),
    driver: digest(read('fallback.mjs')), relay: digest(read('relay.mjs')), fixture: digest(read('fixture.mjs')),
    attempts, attemptsSha256: hashJson(attempts) };
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(attempts);
  for (const row of attempts) {
    assert.equal(row.outcome, tarball ? 'PASS' : 'FAIL');
    assert.equal(row.posts, tarball ? 1 : 2);
    assert.equal(row.status, tarball ? '503' : '409');
  }
} finally {
  if (dir) rmSync(dir, { recursive: true, force: true });
}
