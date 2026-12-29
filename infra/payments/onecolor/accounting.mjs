// SPDX-License-Identifier: Apache-2.0
// BRC-207 Appendix B.1/B.2 expectations are fixture data, independent
// of the provider's arithmetic. This lane tests pure functions, not SPV.
import assert from 'node:assert/strict';
import { LockingScript, OP, P2PKH, Transaction, UnlockingScript, Utils } from '@bsv/sdk';
import { OneColor } from '@bsv/templates';
import { ColorPermissionModule, ColorPlan, colorProtocolID, ISSUE, colorTopic, readAnyTokenOutput, requiredOperations, submissionAssets, supplyChange, transactionTokens } from '@bsv/color-permission-module';
import { point, question } from './provider.mjs';

const pkh = Array(20).fill(7);
const funding = 'ab'.repeat(32);
const id = funding + '_0';
const topic = colorTopic(id);
const bin = (quantity, asset = id) => new OneColor().lock(asset, BigInt(quantity), pkh);
const max = 18446744073709551615n;

function tx(inputs, outputs) {
  const t = new Transaction();
  for (const source of inputs) t.addInput({
    ...(typeof source === 'string' ? { sourceTXID: source } : { sourceTransaction: source }),
    sourceOutputIndex: 0, unlockingScript: new UnlockingScript()
  });
  for (const lockingScript of outputs) t.addOutput({ lockingScript, satoshis: 7 });
  return t;
}

function legacy(op, quantity, asset = id) {
  const data = { p: 'bsv-20', op, amt: String(quantity) };
  if (!op.startsWith('deploy+')) data.id = asset;
  const lock = new LockingScript();
  lock.writeOpCode(OP.OP_FALSE).writeOpCode(OP.OP_IF).writeBin(Utils.toArray('ord', 'utf8'))
    .writeOpCode(OP.OP_1).writeBin(Utils.toArray('application/bsv-20', 'utf8')).writeOpCode(OP.OP_0)
    .writeBin(Utils.toArray(JSON.stringify(data), 'utf8')).writeOpCode(OP.OP_ENDIF);
  return new LockingScript([...lock.chunks, ...new P2PKH().lock(pkh).chunks]);
}

// Value, JSON transfer/burn/mint, binary, authority in/out, transfer/mint/burn.
// A missing expected triple means the intended transition must fail.
const cases = [
  [100, 0, 0, 0, 100, 0, 0, [100, 0, 0]],
  [100, 0, 0, 0, 90, 0, 0, [90, 0, 10]],
  [100, 0, 0, 0, 101, 0, 0],
  [100, 40, 0, 0, 60, 0, 0, [100, 0, 0]],
  [100, 70, 0, 0, 40, 0, 0],
  [100, 20, 10, 0, 60, 0, 0, [80, 0, 20]],
  [100, 20, 10, 0, 80, 0, 0],
  [0, 0, 0, 0, 250, 1, 1, [0, 250, 0]],
  [100, 0, 0, 0, 90, 1, 1, [90, 0, 10]],
  [100, 0, 0, 0, 100, 1, 1, [100, 0, 0]],
  [100, 0, 0, 0, 140, 1, 1, [100, 40, 0]],
  [100, 40, 10, 0, 70, 1, 1, [90, 20, 10]],
  [100, 40, 10, 0, 30, 1, 1, [70, 0, 30]],
  [100, 40, 10, 30, 50, 1, 1, [90, 30, 10]],
  [100, 0, 100, 100, 0, 1, 0, [0, 100, 100]],
  [0, 1, 0, 100, 0, 1, 1],
  [0, 0, 0, 100, 0, 1, 1, [0, 100, 0]],
  [100, 100, 0, 0, 100, 1, 1, [100, 100, 0]],
  [0, 0, 0, 1, 0, 0, 0],
  [max * 2n, 0, 0, 0, max * 2n, 0, 0, [max * 2n, 0, 0]]
];
const authorities = [
  [1, 0, 'authority-end'], [1, 1, 'authority-transfer'], [1, 2, 'authority-split'],
  [2, 0, 'authority-end'], [2, 1, 'authority-combine'], [2, 2, 'authority-transfer'],
  [2, 3, 'authority-split'], [0, 1, 'reject'], [0, 0, 'none']
];
const amounts = n => n === 2n * max ? [max, max] : n ? [BigInt(n)] : [];

export function transitions(api) {
  const counts = { admitted: 0, rejected: 0, authorities: 0, legacyBurnHistoryOnly: 0, walletOperations: 0 };
  for (const [v, t, e, m, b, input, output, expected] of cases) {
    const prior = new Map();
    const src = [...amounts(v), ...Array(input).fill(0n)].map((amount, i) => {
      const source = tx([(10 + i).toString(16).padStart(2, '0').repeat(32)], [bin(amount)]);
      prior.set(point(source), { assetId: id, amount, role: amount ? 'value' : 'authority' });
      return source;
    });
    // B19 has an ordinary carrier input and no admitted token coin.
    const raw = tx(src.length ? src : [funding], [
      ...t ? [legacy('transfer', t)] : [], ...e ? [legacy('burn', e)] : [],
      ...m ? [legacy('mint', m)] : [], ...amounts(b).map(n => bin(n)), ...Array(output).fill(bin(0))
    ]);
    if (!src.length) {
      assert.throws(() => api.admitColor(raw, [topic], prior), /topic/i);
      counts.rejected++;
      continue;
    }
    const { outputs } = api.admitColor(raw, [topic], prior);
    if (!expected) {
      assert.ok(outputs.length < raw.outputs.length);
      counts.rejected++;
      continue;
    }
    assert.equal(outputs.length, raw.outputs.length);
    const total = role => outputs.filter(o => o.role === role).reduce((n, o) => n + o.amount, 0n);
    assert.equal(total('value'), BigInt(expected[0]) + BigInt(expected[1]));
    assert.equal(BigInt(v) - BigInt(expected[0]), BigInt(expected[2]));
    assert.equal(total('burn'), BigInt(e));
    assert.equal(outputs.filter(o => o.role === 'authority').length, output);
    for (const out of outputs.filter(o => o.role === 'burn')) {
      const p = point(raw, out.index);
      const rows = new Map([[p, { assetId: id, beef: raw.toAtomicBEEF(true), spent: false }]]);
      for (const history of [true, false]) {
        const parsed = api.readColorQuestion(question(id, [p], history));
        assert.equal(api.answerColor(parsed, rows).outputs.length, Number(history));
      }
      counts.legacyBurnHistoryOnly++;
    }
    if (!e) {
      const tokens = transactionTokens(raw, true);
      const inputs = tokens.inputs.get(id), outputs = tokens.outputs.get(id);
      const delta = supplyChange(inputs, outputs);
      assert.deepEqual([delta.transferred, delta.minted, delta.burned], expected.map(BigInt));
      const ops = expected.flatMap((n, k) => n ? [['transfer', 'mint', 'burn'][k]] : []);
      if (input) ops.push('authority-transfer');
      assert.deepEqual(requiredOperations(inputs, outputs).sort(), ops.sort());
      counts.walletOperations++;
    }
    counts.admitted++;
  }
  for (const [a, b, result] of authorities) {
    const execute = () => requiredOperations({ value: 0n, authority: a }, { value: 0n, authority: b });
    if (result === 'reject') assert.throws(execute, /authority/);
    else assert.deepEqual(execute(), result === 'none' ? [] : [result]);
    counts.authorities++;
  }
  return counts;
}

export function legacyBoundary(api) {
  const rejected = [];
  const prev = new Map([[funding + '.0', { assetId: id, amount: 100n, role: 'value' }]]);
  const deploy = tx([funding], [new P2PKH().lock(pkh), legacy('deploy+mint', 100)]);
  const asset = deploy.id('hex') + '_1';
  const receipt = api.admitColor(deploy, ['tm_color'], new Map());
  assert.equal(receipt.outputs[0].assetId, asset);
  const spend = tx([deploy], [bin(100, asset)]);
  spend.inputs[0].sourceOutputIndex = 1;
  const transfer = api.admitColor(spend, [colorTopic(asset)], new Map([[point(deploy, 1), receipt.outputs[0]]]));
  assert.equal(transfer.outputs[0].assetId, asset);
  assert.equal(spend.outputs[0].lockingScript.chunks[0].op, 36);
  assert.throws(() => api.admitColor(tx([funding], [new P2PKH().lock(pkh), bin(1, null)]), ['tm_color'], new Map()), /topic/i);
  for (const op of ['deploy+mint', 'transfer', 'mint']) {
    const raw = tx([funding], [legacy(op, 0)]);
    assert.throws(() => readAnyTokenOutput(raw.outputs[0].lockingScript, { txid: raw.id('hex'), vout: 0 }), /positive/);
    const authority = new Map([[funding + '.0', { assetId: id, amount: 0n, role: 'authority' }]]);
    try {
      const result = api.admitColor(raw, [op === 'deploy+mint' ? 'tm_color' : topic],
        op === 'deploy+mint' ? new Map() : op === 'mint' ? authority : prev);
      if (result.outputs.length === 0) rejected.push(op);
    } catch (error) {
      if (op !== 'deploy+mint' || !/topic/i.test(error.message)) throw error;
      rejected.push(op);
    }
  }
  return { legacyIndex: 1, binaryReferenceBytes: 36, rejected };
}

export async function splitTopics(api) {
  const issuances = [60, 90].map((amount, n) => tx([['ab', 'cd'][n].repeat(32)], [bin(amount, null)]));
  const ids = issuances.map(t => t.id('hex') + '_0');
  const prior = new Map(issuances.map(t => [point(t), api.admitColor(t, ['tm_color'], new Map()).outputs[0]]));
  const swap = tx(issuances, [bin(60, ids[0]), bin(90, ids[1])]);
  const topics = ids.map(colorTopic);
  assert.deepEqual(submissionAssets(swap).assetIds, ids);
  assert.throws(() => api.admitColor(swap, topics.slice(0, 1), prior), /topic/i);
  const beef = swap.toAtomicBEEF(true);
  const packets = [];
  const provider = { submit: async (requested, bytes, payload) => {
    packets.push({ count: requested.length, bytes: payload?.length ?? 0 });
    const result = api.admitColor(Transaction.fromAtomicBEEF(bytes), requested, prior,
      requested.length === 1 ? { scope: 'requested' } : undefined);
    assert.deepEqual(Object.keys(result.receipt), requested);
    for (const name of requested) assert.deepEqual(result.receipt[name].outputsToAdmit, [topics.indexOf(name)]);
    return result.receipt;
  } };
  // Probe the real CPM submission method separately from the signed wallet path.
  const module = new ColorPermissionModule({ wallet: {}, provider, requestTokenAccess: async () => false });
  await module.submit(ids, beef, false);
  try {
    await module.submit(ids, beef, false, new Map([[ids[1], [1, 2]]]));
  } catch (error) {
    if (!/topic/i.test(error.message)) throw error;
    return { packets, completed: false };
  }
  return { packets, completed: true };
}

// Exercise decoding independently of the encoder for malformed plans.
export function metadata() {
  const plan = { version: 1, assets: [id], operations: [{ assetId: id, operation: 'transfer' }],
    ownedOutputs: [], inputPositions: [], changePositions: [], sighashTypes: [] };
  const labels = ColorPlan.toLabels(plan);
  assert.deepEqual(ColorPlan.fromLabels(['ordinary', ...labels.toReversed()]), plan);
  const toLabels = text => {
    const chunks = Buffer.from(text).toString('hex').match(/.{1,200}/g);
    return chunks.map((bytes, n) => ['p color plan', n, chunks.length, bytes].join(' '));
  };
  const invalid = [
    labels.slice(1), [labels[0], ...labels],
    toLabels(JSON.stringify(plan).replace('"version":1', '"version":1,"version":1')),
    toLabels(JSON.stringify({ ...plan, service: 'https://untrusted.invalid/' })),
    toLabels(JSON.stringify({ ...plan, inputTopics: [topic] })),
    toLabels(JSON.stringify({ ...plan, version: true })),
    toLabels(JSON.stringify({ ...plan, assets: [id.toUpperCase()] })),
    toLabels(JSON.stringify({ ...plan, assets: [id + '0'] })),
    ['p color plan 0 1 fffe'], ['p color plan 0 999999999999999999999999 00']
  ];
  for (const bad of invalid) assert.throws(() => ColorPlan.fromLabels(bad));
  assert.deepEqual(colorProtocolID(ISSUE, 'AQ==', 'Ag=='), [2, 'p color issue 41513d3d 41673d3d']);
  return { reordered: true, refused: invalid.length, canonicalIssueKey: true };
}
