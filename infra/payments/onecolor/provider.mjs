// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. The custody of roots, serialisation and rollback here
// belong to the fixture. Exercise the candidate's actual admission and lookup.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { Spend, Transaction } from '@bsv/sdk';
import { digest } from '../../../src/json.mjs';

export const priorCommit = 'a9ac003451f4f93423169924029b98247e2edf48';
export const priorHash = 'd8ee31605558836d81434d477877e868b9dad2ed8df96f030d983db35a138799';

export const commit = 'dccee0c7120e72ceb172d6f2c6d0e6fe20ebfd88';
export const sourceHash = '6cc301fef7d29dc1bff5baf71d0fc809fc5efb2baa397c666d53f4a6fd55b6d6';

export async function loadCandidate(repo, baseline = false) {
  const revision = baseline ? priorCommit : commit;
  const raw = execFileSync('git', ['-C', repo, 'show', revision + ':packages/overlays/topics/src/color/ColorOverlay.ts']);
  return loadSource(raw, baseline ? priorHash : sourceHash);
}

export async function loadSource(raw, expected) {
  assert.equal(digest(raw), expected);
  let source = stripTypeScriptTypes(raw.toString());
  for (const pkg of ['@bsv/sdk', '@bsv/templates']) {
    source = source.replace("'" + pkg + "'", "'" + import.meta.resolve(pkg) + "'");
  }
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}

export const point = (tx, index = 0) => tx.id('hex') + '.' + index;
export const inputPoint = i => (i.sourceTXID ?? i.sourceTransaction?.id('hex')) + '.' + i.sourceOutputIndex;
export const question = (assetId, outpoints, history = false) => ({
  service: 'ls_color_' + assetId, query: {
    version: 1, type: history ? 'color-admission' : 'color-spendability',
    topic: 'tm_color_' + assetId, assetId, outpoints
  }
});

// Use independently retained funding sources, not the child's input metadata.
export function validate(tx, source) {
  let value = 0;
  assert.ok(tx.inputs.length);
  tx.inputs.forEach((i, inputIndex) => {
    const parent = source(inputPoint(i).slice(0, 64));
    assert.ok(parent, 'Missing parent');
    const out = parent.outputs[i.sourceOutputIndex];
    assert.ok(out);
    value += out.satoshis;
    assert.ok(new Spend({
      sourceTXID: parent.id('hex'), sourceOutputIndex: i.sourceOutputIndex,
      sourceSatoshis: out.satoshis, lockingScript: out.lockingScript, transactionVersion: tx.version,
      inputIndex, otherInputs: tx.inputs.filter((_, n) => n !== inputIndex),
      unlockingScript: i.unlockingScript, outputs: tx.outputs,
      inputSequence: i.sequence ?? 0xffffffff, lockTime: tx.lockTime
    }).validate(), 'Invalid spend');
  });
  assert.ok(tx.outputs.every(o => o.satoshis >= 0));
  assert.ok(value >= tx.outputs.reduce((sum, o) => sum + o.satoshis, 0));
}

export class Provider {
  constructor(filename, candidate, funding) {
    this.api = candidate;
    this.roots = funding;
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS txs(id TEXT PRIMARY KEY, beef BLOB, topics TEXT, receipt TEXT);
      CREATE TABLE IF NOT EXISTS coins(point TEXT PRIMARY KEY, id TEXT, asset TEXT, role TEXT, amount TEXT);
      CREATE TABLE IF NOT EXISTS spends(point TEXT PRIMARY KEY, child TEXT);
    `);
  }
  close() { this.db.close(); }
  transaction(write, fn) {
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const answer = fn();
      this.db.exec('COMMIT');
      return answer;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  lookup = q => this.transaction(false, () => {
    const parsed = this.api.readColorQuestion(q);
    const rows = new Map();
    for (const p of parsed.outpoints) {
      const row = this.db.prepare(`SELECT asset, beef, child FROM coins JOIN txs USING (id)
        LEFT JOIN spends USING (point) WHERE point=?`).get(p);
      if (row) rows.set(p, { assetId: row.asset, spent: !!row.child, beef: Array.from(row.beef) });
    }
    return this.api.answerColor(parsed, rows);
  });
  spendability = async (id, points) => this.lookup(question(id, points));
  admission = async (id, points) => this.lookup(question(id, points, true));
  recorded(id) {
    const row = this.db.prepare('SELECT beef FROM txs WHERE id=?').get(id);
    return row && Transaction.fromAtomicBEEF(Array.from(row.beef));
  }
  submit = async (topics, beef) => this.transaction(true, () => {
    const tx = Transaction.fromAtomicBEEF(beef);
    const id = tx.id('hex');
    const key = JSON.stringify([...topics].sort());
    const cached = this.db.prepare('SELECT topics, receipt FROM txs WHERE id=?').get(id);
    if (cached) {
      assert.equal(cached.topics, key, 'Replay topics changed');
      return JSON.parse(cached.receipt);
    }
    validate(tx, parent => this.roots.get(parent) ?? this.recorded(parent));
    const prior = new Map();
    for (const p of tx.inputs.map(inputPoint)) {
      assert.ok(!this.db.prepare('SELECT child FROM spends WHERE point=?').get(p), 'Already spent');
      const row = this.db.prepare('SELECT * FROM coins WHERE point=?').get(p);
      if (row) prior.set(p, { assetId: row.asset, role: row.role, amount: BigInt(row.amount) });
    }
    const result = this.api.admitColor(tx, topics, prior);
    for (const p of result.inputs) this.db.prepare('INSERT INTO spends VALUES(?,?)').run(p, id);
    for (const out of result.outputs) {
      this.db.prepare('INSERT INTO coins VALUES(?,?,?,?,?)').run(point(tx, out.index), id, out.assetId, out.role, String(out.amount));
    }
    this.db.prepare('INSERT INTO txs VALUES(?,?,?,?)').run(id, Uint8Array.from(beef), key, JSON.stringify(result.receipt));
    return result.receipt;
  });
  rewindLeaf(id) {
    this.transaction(true, () => {
      assert.ok(this.recorded(id));
      assert.ok(!this.db.prepare('SELECT child FROM spends WHERE substr(point,1,64)=?').get(id), 'Child still present');
      this.db.prepare('DELETE FROM coins WHERE id=?').run(id);
      this.db.prepare('DELETE FROM spends WHERE child=?').run(id);
      this.db.prepare('DELETE FROM txs WHERE id=?').run(id);
    });
  }
}
