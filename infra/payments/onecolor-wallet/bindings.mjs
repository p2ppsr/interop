// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Isolate this runner in its own process.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { ColorPermissionModule } from '@bsv/color-permission-module';
import * as installed from '@bsv/wallet-toolbox-client';

// The component control intentionally retains its earlier dependency tree.
// Resolve its shared host and the packed client against this wallet lock.
const component = new URL('../onecolor/', import.meta.url).href;
const bindings = new Set(['@bsv/sdk', '@bsv/templates', '@bsv/color-permission-module',
  '@bsv/wallet-toolbox-client', 'fake-indexeddb/auto']);
registerHooks({ resolve(name, context, next) {
  if (context.parentURL?.startsWith(component) && bindings.has(name)) {
    return next(name, { ...context, parentURL: import.meta.url });
  }
  return next(name, context);
} });
const { host: createHost } = await import('../onecolor/wallet.mjs');
const { commit, loadCandidate, Provider, sourceHash } = await import('../onecolor/provider.mjs');

export { installed, commit, loadCandidate, Provider, sourceHash };

export async function host(db, roots, api = installed) {
  const subject = await createHost(db, roots, api);
  assert(subject.color instanceof ColorPermissionModule);
  assert(subject.manager instanceof api.WalletPermissionsManager);
  return subject;
}

if (import.meta.main) {
  globalThis.fetch = () => { throw Error('Network request outside the lab'); };
  const roots = new Map();
  const db = new Provider(':memory:', await loadCandidate(process.argv[2]), roots);
  const a = await host(db, roots), b = await host(db, roots);
  try {
    const issued = await a.send(a);
    const id = issued.tx.id('hex') + '_0';
    const payment = await a.send(b, id, 29n);
    assert.equal((await b.receive(payment.tx, payment.remittance)).accepted, true);
    const received = [await a.balance(id), await b.balance(id)];
    assert.deepEqual(received, [71, 29]);
    const back = await b.send(a, id, 9n);
    assert.equal((await a.receive(back.tx, back.remittance)).accepted, true);
    const returned = [await a.balance(id), await b.balance(id)];
    assert.deepEqual(returned, [80, 20]);
    console.log(JSON.stringify({ claim: 'LAB_SELF_TEST_ONLY', received, returned }));
  } finally {
    await a.close();
    await b.close();
    db.close();
  }
}
