// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Test only trusted, independently packed clients.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { cases, verify, originalPack } from './verify.mjs';
import { digest, hashJson } from '../../../src/json.mjs';

const [destination, tarball, sha, extra] = process.argv.slice(2);
assert.ok(destination && !extra && (tarball ? /^[a-f0-9]{64}$/.test(sha) : !sha),
  'Usage: node run.mjs OUTPUT.json [LOCAL_PACK.tgz SHA256]');
const dir = import.meta.dirname;
const name = '@bsv/wallet-toolbox-client';
const read = file => readFileSync(join(dir, file));
const locked = JSON.parse(read('package-lock.json')).packages;
const published = locked['node_modules/' + name];
const profile = !tarball ? 'published' : sha === originalPack ? 'first' : 'candidate';
const identity = '02' + 'a'.repeat(64);
const local = '1'.repeat(64), other = '2'.repeat(64), foreign = '3'.repeat(64);
const label = value => ({ [local]: 'local', [other]: 'backup', [foreign]: 'external' })[value];
const txid = 'e'.repeat(64), satoshis = 10009;
let externalRequests = 0;
globalThis.fetch = async () => { externalRequests++; throw new Error('No transport in this fixture'); };

async function exercise({ WalletStorageManager, StorageIdb }, variant, repetition) {
  const names = [crypto.randomUUID(), crypto.randomUUID()];
  const row = { variant, repetition, outcome: 'PASS', calls: [] };
  const providers = [];
  const pair = async initial => {
    for (const [index, key] of [local, other].entries()) {
      const db = new StorageIdb({ chain: 'test', feeModel: { model: 'sat/kb', value: 1 }, commissionSatoshis: 0 });
      providers.push(db);
      db.dbName = names[index];
      if (key === other) db.endpointUrl = 'https://backup.invalid';
      if (initial) await db.migrate('Test ' + index, key);
      await db.makeAvailable();
      assert.equal(db.getSettings().storageIdentityKey, key);
    }
    const manager = new WalletStorageManager(identity, providers[0], [providers[1]]);
    await manager.makeAvailable();
    return manager;
  };
  const close = async () => {
    for (const db of providers.splice(0)) await db.destroy();
  };
  // Read persisted records directly. Authorization and a successful method
  // return are both independent observations, never the primary oracle.
  async function inspect(manager) {
    const stores = [];
    for (const db of providers) {
      const users = await db.db.getAll('users');
      assert.equal(users.length, 1);
      const [user] = users;
      assert.equal(user.identityKey, identity);
      const outputs = await db.db.getAll('outputs');
      const entries = await db.db.getAll('transactions');
      assert.equal(outputs.length, 1);
      assert.equal(entries.length, 1);
      const [output] = outputs, [entry] = entries;
      assert.deepEqual([output.userId, output.txid, output.vout, output.satoshis, output.spendable],
        [user.userId, txid, 0, satoshis, true]);
      assert.deepEqual([entry.userId, entry.txid, entry.transactionId, entry.satoshis, entry.isOutgoing],
        [user.userId, txid, output.transactionId, satoshis, false]);
      assert.equal(await db.db.count('commissions'), 0);
      stores.push(label(user.activeStorage));
    }
    let authorization;
    try {
      authorization = (await manager.getAuth(true)).isActive;
    } catch (error) {
      if (error.code !== 'WERR_NOT_ACTIVE') throw error;
      authorization = false;
    }
    return { stores, authorization, cached: label(manager.getActiveStore()), recordsIntact: true };
  }
  try {
    const manager = await pair(true);
    const [first, second] = providers;
    await manager.setActive(local);
    const { userId } = await manager.getAuth(true);
    const [{ basketId }] = await first.findOutputBaskets({ partial: { userId, name: 'default' } });
    const date = new Date();
    const record = { userId, txid, satoshis, created_at: date, updated_at: date };
    const transactionId = await first.insertTransaction({ ...record, transactionId: 0,
      status: 'completed', reference: 'Zml4dHVyZQ==', description: 'Test credit', isOutgoing: false });
    await first.insertOutput({ ...record, transactionId, basketId, outputId: 0, vout: 0, change: true,
      spendable: true, outputDescription: 'Test output', purpose: 'fixture', providedBy: 'you',
      type: 'custom', lockingScript: [81] });
    const { user } = await second.findOrInsertUser(identity);
    await manager.syncToWriter({ identityKey: identity, userId: user.userId, isActive: false }, second);
    const both = key => ({ stores: [key, key], authorization: true, cached: key, recordsIntact: true });
    assert.deepEqual(await inspect(manager), both('local'));
    const changed = variant.startsWith('changed-before-');
    const sourceChanged = variant === 'source-changed-during-copy';
    const interrupted = variant === 'changed-during-copy' || sourceChanged;
    const source = variant === 'source-drops-selection';
    const refusing = variant === 'accepted-without-writing';
    const same = variant === 'same-primary' || variant === 'changed-before-noop';
    await second.updateUser(user.userId, { updated_at: new Date(Date.now() + 60000),
      ...(changed ? { activeStorage: foreign } : {}) });
    if (interrupted) {
      const process = second.processSyncChunk.bind(second);
      second.processSyncChunk = async (...args) => {
        const result = await process(...args);
        if (!result.done) return result;
        const store = sourceChanged ? first : second;
        await store.updateUser(sourceChanged ? userId : user.userId,
          { activeStorage: foreign, updated_at: new Date(Date.now() + 60000) });
        row.injected = true;
        return result;
      };
    }
    for (const db of providers) {
      // Newer providers use conditional writes on both stores. Drop the
      // actual write while returning that interface's success value.
      for (const [method, success] of [['setActive', 1], ['compareAndSetActive', true]]) {
        if (typeof db[method] !== 'function') continue;
        const apply = db[method].bind(db);
        db[method] = async (...args) => {
          row.calls.push(label(db.getSettings().storageIdentityKey));
          if ((refusing && db === second) || (source && db === first)) return success;
          return apply(...args);
        };
      }
    }
    try {
      await manager.setActive(same ? local : other);
      row.decision = 'acknowledged';
    } catch (error) {
      if (error.code !== 'WERR_INVALID_OPERATION') throw error;
      row.decision = 'refused';
    }
    row.immediate = await inspect(manager);
    await close();
    const reopened = await pair(false);
    row.reopened = await inspect(reopened);
    if (source) {
      assert.equal(row.decision, 'refused', 'Source failed to persist the change');
      assert.deepEqual(row.calls, ['local'], 'Destination was promoted before the source agreed');
      assert.deepEqual(row.immediate, both('local'));
      assert.deepEqual(row.reopened, both('local'));
    } else if (changed || interrupted || refusing) {
      if (interrupted) assert.equal(row.injected, true);
      const expected = sourceChanged ? ['external', 'local'] :
        [changed ? 'local' : 'backup', refusing ? 'local' : 'external'];
      assert.equal(row.decision, 'refused', 'Acknowledged selection despite disagreement');
      assert.deepEqual(row.calls, changed ? [] : interrupted ? ['local'] : ['local', 'backup'],
        'Destination was promoted despite a change during copy');
      for (const snapshot of [row.immediate, row.reopened]) {
        assert.equal(snapshot.authorization, false);
        assert.deepEqual(snapshot.stores, expected);
      }
    } else {
      assert.equal(row.decision, 'acknowledged');
      for (const snapshot of [row.immediate, row.reopened]) {
        assert.deepEqual(snapshot, both(same ? 'local' : 'backup'), 'Selected primary did not persist in both stores');
      }
      if (same) assert.deepEqual(row.calls, []);
    }
    if (!same && !changed && !interrupted) {
      await reopened.setActive(other);
      row.reconciled = await inspect(reopened);
      assert.deepEqual(row.reconciled, both('backup'));
      await reopened.setActive(local);
      row.returned = await inspect(reopened);
      assert.deepEqual(row.returned, both('local'));
    }
  } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error;
    row.outcome = 'FAIL';
    row.reason = error.message.split('\n')[0];
  } finally {
    await close();
    for (const dbName of names) await deleteDB(dbName);
  }
  return row;
}

let scratch;
try {
  let entry = name;
  if (tarball) {
    const archive = readFileSync(tarball);
    assert.equal(digest(archive), sha);
    scratch = mkdtempSync(join(dir, 'node_modules/tpnil-'));
    execFileSync('tar', ['-xzf', '-', '--strip-components', '1'], { cwd: scratch, input: archive });
    assert.equal(JSON.parse(readFileSync(join(scratch, 'package.json'))).name, name);
    entry = pathToFileURL(join(scratch, 'out/index.client.mjs')).href;
  }
  const client = await import(entry);
  const attempts = [];
  for (const repetition of [1, 2]) {
    for (const variant of cases) attempts.push(await exercise(client, variant, repetition));
  }
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  for (const attempt of attempts) summary[attempt.outcome]++;
  const report = {
    schema: 'tpnil-primary-selection@1', claim: 'LAB_SELF_TEST_ONLY', profile,
    completed: new Date().toISOString(), node: process.version, platform: process.platform + '-' + process.arch,
    driverSha256: digest(read('run.mjs')), verifierSha256: digest(read('verify.mjs')),
    lockSha256: digest(read('package-lock.json')),
    client: tarball ? { name, sha256: sha } : { name, version: published.version, integrity: published.integrity },
    externalRequests, summary, attemptsSha256: hashJson(attempts), attempts
  };
  writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(profile, summary);
  verify(report);
} finally {
  if (scratch) rmSync(scratch, { recursive: true });
}
