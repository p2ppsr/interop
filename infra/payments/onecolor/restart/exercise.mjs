// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Each generation gets new wallet, database, provider and module handles.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { CachedKeyDeriver, Transaction } from '@bsv/sdk';
import * as topics from '@bsv/overlay-topics';
import { ColorPermissionModule, assetBasket, assetTag } from '@bsv/color-permission-module';
import { Wallet, WalletPermissionsManager, StorageIdb, StorageProvider, WalletStorageManager } from '@bsv/wallet-toolbox-client';
import { digest } from '../../../../src/json.mjs';
import { Provider, inputPoint, point } from '../provider.mjs';
import { host } from '../wallet.mjs';

function openStore(dir) {
  const journal = new DatabaseSync(join(dir, 'journal.sqlite'));
  journal.exec('CREATE TABLE IF NOT EXISTS entries (k TEXT PRIMARY KEY, v TEXT)');
  return {
    get: async key => journal.prepare('SELECT v FROM entries WHERE k=?').get(key)?.v,
    set: async (k, v) => { journal.prepare('INSERT OR REPLACE INTO entries VALUES (?,?)').run(k, v); },
    delete: async k => { journal.prepare('DELETE FROM entries WHERE k=?').run(k); },
    keys: async prefix => journal.prepare('SELECT k FROM entries').all().map(r => r.k).filter(k => k.startsWith(prefix)),
    close: () => journal.close()
  };
}

export async function exercise(dir, fault) {
  const roots = new Map(), trusted = new Map();
  const attempts = [], admissions = [], credits = [];
  let creates = 0;
  const open = () => new Provider(join(dir, 'provider.sqlite'), topics, trusted);
  let db = open(), store = openStore(dir);
  const provider = {
    admission: async (...args) => db.admission(...args),
    spendability: async (...args) => db.spendability(...args),
    submit: async (names, bytes) => {
      const tx = Transaction.fromAtomicBEEF(bytes);
      const id = tx.id('hex');
      assert.equal(tx.inputs.length, 1);
      const parent = inputPoint(tx.inputs[0]);
      const beef = digest(Uint8Array.from(bytes));
      const attempt = { id, parent, beef, accepted: false };
      attempts.push(attempt);
      if (attempts.length === 1 && fault === 'lostReply') {
        const source = roots.get(parent.slice(0, 64));
        trusted.set(source.id('hex'), source);
      }
      const reply = await db.submit(names, bytes);
      attempt.accepted = true;
      if (fault === 'lostReply' && attempts.length === 1) throw Error('Interrupted after commit');
      return reply;
    }
  };
  // Funding is available to the wallet. The service has to establish its own
  // trusted copy before accepting deployment, even though the BEEF includes it.
  const original = await host(provider, roots, undefined, store);
  const { identity, prompts, recorded } = original;
  const dbName = original.db.dbName;
  const services = original.wallet.getServices();
  const root = original.wallet.keyDeriver.rootKey;
  let { wallet, color, manager, close } = original;
  const observe = () => {
    const create = wallet.createAction.bind(wallet);
    wallet.createAction = async (...args) => {
      creates++;
      return create(...args);
    };
    const internalize = wallet.internalizeAction.bind(wallet);
    wallet.internalizeAction = async (...args) => {
      const credit = Transaction.fromAtomicBEEF(args[0].tx);
      credits.push(credit.id('hex'));
      return internalize(...args);
    };
  };
  const restart = async () => {
    await close();
    db.close();
    store.close();
    db = open();
    store = openStore(dir);
    const idb = new StorageIdb(StorageProvider.createStorageBaseOptions('test'));
    idb.dbName = dbName;
    await idb.makeAvailable();
    const storage = new WalletStorageManager(identity, idb);
    close = () => storage.destroy();
    await storage.makeAvailable();
    wallet = new Wallet({ chain: 'test', storage, keyDeriver: new CachedKeyDeriver(root), services });
    observe();
    color = new ColorPermissionModule({ wallet, provider, store, requestTokenAccess: async (_, message) => {
      prompts.push(JSON.parse(message).type);
      return true;
    } });
    manager = new WalletPermissionsManager(wallet, 'admin.example', {
      permissionModules: { color }, seekSpendingPermissions: false, encryptWalletMetadata: true
    });
  };
  try {
    observe();
    await assert.rejects(original.send(original), error => {
      assert.match(error.message, /admission remains pending/);
      assert.match(error.cause?.message, fault === 'lostReply' ? /Interrupted after commit/ : /Missing parent/);
      return true;
    });
    const [{ id, parent, beef }] = attempts;
    const source = roots.get(parent.slice(0, 64));
    assert.equal(point(source), parent);
    const funding = Transaction.fromAtomicBEEF(source.toAtomicBEEF());
    assert.equal(funding.id('hex'), source.id('hex'));
    const asset = id + '_0';
    const balance = async () => {
      const rows = await wallet.listOutputs({ basket: assetBasket(asset, 'value'), include: 'locking scripts' });
      const { totalOutputs } = await manager.listOutputs({ basket: 'p color balance ' + assetTag(asset) }, 'lab.example');
      return { held: rows.outputs.map(row => row.outpoint), units: totalOutputs };
    };
    const snapshot = async () => {
      const pending = await color.pendingDeployments();
      const keys = (await store.keys('')).filter(k => k.endsWith('.' + id));
      assert.equal(keys.length, pending.length);
      if (pending.length) {
        const ciphertext = await store.get(keys[0]);
        assert.ok(ciphertext && !ciphertext.includes(id) && !ciphertext.includes('derivationPrefix'));
      }
      const { n } = db.db.prepare('SELECT COUNT(*) AS n FROM txs').get();
      admissions.push({ pending, ...await balance(), persisted: n, posts: attempts.length, credits: credits.length });
    };
    await snapshot();
    await restart();
    await snapshot();
    if (fault === 'missingParent') {
      await assert.rejects(color.retryDeployment(id), error => {
        assert.match(error.cause?.message, /Missing parent/);
        return true;
      });
      await snapshot();
      await restart();
      // Restore only the independently retained original, never a parent
      // supplied by the transaction under test.
      trusted.set(funding.id('hex'), funding);
    }
    const before = prompts.filter(p => p === 'color_send').length;
    assert.equal(before, 1);
    await Promise.all([color.retryDeployment(id), color.retryDeployment(id)]);
    await snapshot();
    await restart();
    await color.retryDeployment(id);
    await snapshot();
    assert.ok(attempts.every(a => a.id === id && a.parent === parent && a.beef === beef));
    assert.deepEqual(credits, [id]);
    assert.equal(attempts.filter(a => a.accepted).length, 1);
    const accepted = db.recorded(id);
    assert.equal(accepted.id('hex'), id);
    const saved = db.db.prepare('SELECT point, amount, asset FROM coins WHERE id=?').all(id);
    assert.deepEqual(saved.map(r => [r.point, r.amount, r.asset]), [[id + '.0', '100', asset]]);
    return { fault, attempts, admissions, credits, creates, broadcast: recorded,
      approvals: prompts.filter(p => p === 'color_send').length };
  } finally {
    await close();
    store.close();
    db.close();
  }
}
