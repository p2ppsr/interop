// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. The wallets, permissions and relay effects here are fixtures.
import assert from 'node:assert/strict';

const A = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const B = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const origin = 'app.example';
const scope = 'https://app.example:8443';
export const tasks = ['send', 'receive', 'return', 'acknowledgment'];

export function fixture(sdk, adapter) {
  const { WalletClient, WalletSessionRegistry, WalletSessionError, WALLET_SESSION_PROTOCOL, Transaction, Script } = sdk;
  let clock = Date.now(), sequence = 0, pendingApproval, afterRead, afterCredit, pendingRaw;
  const trace = [], calls = { A: { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 }, B: { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 } };
  const tx = new Transaction();
  tx.addOutput({ satoshis: 1, lockingScript: Script.fromHex('51') });
  const txid = tx.id('hex');
  const expected = { identityKey: A, network: 'mainnet' };
  const raw = label => ({
    getVersion: async () => ({ version: '1.0.0-fixture' }),
    getPublicKey: async () => ({ publicKey: label === 'A' ? A : B }),
    getNetwork: async () => { const value = { network: 'mainnet' }; afterRead?.(); afterRead = undefined; return value; },
    createAction: async () => { calls[label].actions++; trace.push(label + ':action'); await pendingRaw?.(); return { txid }; },
    internalizeAction: async () => { calls[label].credits++; trace.push(label + ':credit'); afterCredit?.(); return { accepted: true }; },
    createSignature: async () => {
      // Canonical DER fixture bytes, never an actual signature or wallet key.
      calls[label].authorizations++; trace.push(label + ':auth');
      return { signature: [48, 6, 2, 1, 1, 2, 1, 1] };
    }
  });
  const wallets = { A: raw('A'), B: raw('B') };
  let current = { wallet: wallets.A, permissionsManager: undefined, network: 'main', epoch: 1, unavailable: false };
  let registry, native, admission;
  const isCurrent = capture => current.wallet === capture.wallet && current.permissionsManager === capture.permissionsManager &&
    current.network === capture.network && current.epoch === capture.epoch && !current.unavailable;
  function permissions(label) {
    const capture = { ...current, wallet: wallets[label] };
    const assertCurrent = () => {
      if (!isCurrent(capture)) throw new WalletSessionError();
    };
    const guard = adapter.guardWalletSessionEffects || adapter.guardNativeWalletEffects;
    assert.equal(typeof guard, 'function', 'the provider raw-wallet guard is required');
    const guarded = guard(wallets[label], assertCurrent);
    const pm = new Proxy(guarded, { get(target, key) {
      const member = target[key];
      if (!['createAction', 'internalizeAction', 'createSignature'].includes(key)) return member;
      return async (...args) => { await pendingApproval?.(); admission?.assertCurrent(); return member.apply(target, args); };
    } });
    capture.permissionsManager = pm;
    return pm;
  }
  current.permissionsManager = permissions('A');
  if (adapter.createNativeWalletSessions) {
    const originalNow = Date.now;
    try { Date.now = () => clock; native = adapter.createNativeWalletSessions(() => current); }
    finally { Date.now = originalNow; }
  } else registry = new WalletSessionRegistry(() => ({ wallet: current.permissionsManager,
    identityKey: current.wallet === wallets.A ? A : B, network: current.network === 'main' ? 'mainnet' : 'testnet', epoch: current.epoch }),
  { now: () => clock, randomBytes: () => Array(31).fill(0).concat(++sequence) });
  const request = { protocol: WALLET_SESSION_PROTOCOL, ...expected };
  const create = async (caller = origin, transport = scope) => native ? native.create(request, caller, transport) : registry.create(request, caller, transport);
  const resolve = (token, caller = origin, transport = scope) => {
    if (!native) return registry.resolve(token, caller, transport);
    admission = native.resolve(token, caller, transport);
    const admitted = admission;
    return new Proxy(admitted.permissionsManager, { get(target, key) {
      const member = target[key];
      return typeof member !== 'function' ? member : (...args) => { admitted.assertAdmitted(); return member.apply(target, args); };
    } });
  };
  const provider = {
    ...wallets.A,
    bindSession: async () => { const binding = await create(); return resolve(binding.sessionToken); }
  };
  const client = new WalletClient(provider, origin);
  const act = async (wallet, task) => {
    if (task === 'send') await wallet.createAction({ description: 'Send fixture payment', options: { returnTXIDOnly: true } });
    if (task === 'receive' || task === 'return') await wallet.internalizeAction({ tx: Array.from(tx.toAtomicBEEF()),
      outputs: [{ outputIndex: 0, protocol: 'basket insertion', insertionRemittance: { basket: 'fixture' } }],
      description: 'Receive original fixture', labels: [] });
    if (task === 'return') await wallet.createAction({ description: 'Return original fixture', options: { returnTXIDOnly: true } });
    if (task === 'acknowledgment') {
      await wallet.createSignature({ data: [1], protocolID: [1, 'fixture delivery'], keyID: 'ack', counterparty: A });
      calls.A.acknowledgments++; trace.push('A:relay-ack');
    }
  };
  const switchTo = label => { current = { ...current, wallet: wallets[label], epoch: current.epoch + 1 }; current.permissionsManager = permissions(label); };
  return { sdk, client, expected, act, calls, trace, create, resolve,
    bind: () => client.bindSession(expected), switchTo,
    finalReadSwitch: () => { afterRead = () => switchTo('B'); },
    promptSwitch: () => { pendingApproval = async () => { switchTo('B'); pendingApproval = undefined; }; },
    networkSwitch: () => { current = { ...current, network: 'test' }; },
    epochSwitch: () => { current = { ...current, epoch: current.epoch + 1 }; },
    replacePermissions: () => { current = { ...current, permissionsManager: permissions('A') }; },
    epochSwitchBack: () => { const saved = { ...current }; switchTo('B'); current = { ...saved, epoch: saved.epoch + 2 }; },
    context: () => ({ ...current }),
    tick: ms => { clock += ms; },
    expire: () => { clock += 300_000; },
    promptExpire: () => { pendingApproval = async () => { clock += 300_000; pendingApproval = undefined; }; },
    deferRaw: () => { let release; const pending = new Promise(r => { release = r; }); pendingRaw = () => pending; return release; },
    creditThenSwitch: () => { afterCredit = () => switchTo('B'); },
    creditThenLoseReply: () => { afterCredit = () => { switchTo('B'); throw new Error('Fixture lost credit response'); }; },
    restoreA: () => { afterCredit = undefined; switchTo('A'); },
    legacy: new WalletClient({ ...wallets.A, getNetwork: async () => ({ network: 'mainnet' }) }, origin),
    hasClock: !!registry, origin, scope, A, B
  };
}

async function denied(f, run) {
  const before = structuredClone(f.calls);
  await assert.rejects(async () => await run(), error => error.code === 'WALLET_SESSION_CHANGED');
  assert.deepEqual(f.calls, before, 'a rejected stale session reached a wallet effect');
  assert.deepEqual(f.calls.B, { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 });
}

export async function exercise(sdk, adapter) {
  const observations = [];
  const run = async (name, operation) => {
    const f = fixture(sdk, adapter);
    try { await operation(f); } catch (error) { error.message = '[' + name + '] ' + error.message; throw error; }
    assert.deepEqual(f.calls.B, { actions: 0, credits: 0, authorizations: 0, acknowledgments: 0 });
    observations.push({ name, outcome: 'PASS', calls: f.calls, trace: f.trace });
  };
  for (const task of tasks) {
    await run('control-' + task, async f => { await f.act(await f.bind(), task); });
    await run('final-network-read-' + task, async f => {
      const bound = await f.bind(); f.finalReadSwitch(); await bound.getNetwork({}); await denied(f, () => f.act(bound, task));
    });
    await run('approval-resume-' + task, async f => { const bound = await f.bind(); f.promptSwitch(); await denied(f, () => f.act(bound, task)); });
  }
  for (const [name, update, changed] of [
    ['network', 'networkSwitch', 'network'], ['epoch', 'epochSwitch', 'epoch'],
    ['epoch-roundtrip', 'epochSwitchBack', 'epoch'], ['permissions', 'replacePermissions', 'permissionsManager']
  ]) {
    await run(name, async f => {
      const binding = await f.create(); const bound = new sdk.WalletClient(f.resolve(binding.sessionToken), f.origin);
      const before = f.context(); f[update](); const after = f.context();
      // Only the named capture dimension changes. In particular, epoch roundtrip
      // restores the exact original raw wallet and permission manager references.
      for (const key of Object.keys(before)) if (key !== changed) assert.equal(after[key], before[key], name + ' unexpectedly changes ' + key);
      assert.notEqual(after[changed], before[changed]);
      // Resolve itself must reject: the lab's raw effect guard cannot mask an
      // omitted SDK registry dimension check. No effect is needed for this oracle.
      assert.throws(() => f.resolve(binding.sessionToken), error => error.code === 'WALLET_SESSION_CHANGED');
      await denied(f, () => f.act(bound, 'send'));
    });
  }
  await run('exact-origin', async f => {
    const binding = await f.create();
    for (const [caller, originScope] of [[f.origin, 'http://app.example:8443'], [f.origin, 'https://other.example:8443'], [f.origin, 'https://app.example:8444'], ['other.example', f.scope]])
      assert.throws(() => f.resolve(binding.sessionToken, caller, originScope));
    await f.act(new sdk.WalletClient(f.resolve(binding.sessionToken), f.origin), 'send');
  });
  await run('one-credit-after-uncertain-write', async f => {
    const bound = await f.bind(); f.creditThenLoseReply();
    await assert.rejects(() => f.act(bound, 'receive'), /Fixture lost credit response/);
    await denied(f, () => f.act(bound, 'receive'));
    await denied(f, () => f.act(bound, 'acknowledgment'));
    assert.equal(f.calls.A.credits, 1); assert.equal(f.calls.A.actions, 0);
    f.restoreA(); const fresh = await f.bind();
    // The fixture ledger confirms the original credit before cleanup.
    assert.equal(f.calls.A.credits, 1);
    await f.act(fresh, 'acknowledgment');
    assert.equal(f.calls.A.credits, 1); assert.equal(f.calls.A.actions, 0);
  });
  await run('return-after-credit-profile-change', async f => {
    const bound = await f.bind(); f.creditThenSwitch();
    await assert.rejects(() => f.act(bound, 'return'), error => error.code === 'WALLET_SESSION_CHANGED');
    assert.equal(f.calls.A.credits, 1); assert.equal(f.calls.A.actions, 0);
  });
  await run('legacy-unsupported', async f => {
    assert.deepEqual(await f.legacy.getNetwork({}), { network: 'mainnet' });
    await assert.rejects(() => f.legacy.bindSession(f.expected), error => error.code === 'WALLET_SESSION_UNSUPPORTED');
  });
  observations.at(-1).outcome = 'UNSUPPORTED';
  {
    await run('ttl-no-renewal', async f => { const first = await f.create(); f.tick(100); const again = await f.create(); assert.deepEqual(first, again); f.expire(); await denied(f, () => f.act(new sdk.WalletClient(f.resolve(first.sessionToken), f.origin), 'send')); });
    await run('ttl-expired-next-invocation', async f => { const bound = await f.bind(); f.expire(); await denied(f, () => f.act(bound, 'send')); });
    await run('ttl-delayed-permission', async f => { const bound = await f.bind(); f.promptExpire(); await f.act(bound, 'send'); assert.equal(f.calls.A.actions, 1); });
    await run('ttl-inflight-result', async f => {
      const bound = await f.bind(), release = f.deferRaw();
      const pending = f.act(bound, 'send');
      let failure; pending.catch(error => { failure = error; });
      for (let turn = 0; !f.calls.A.actions && !failure && turn < 100; turn++) await new Promise(r => setImmediate(r));
      if (failure) throw failure;
      assert.equal(f.calls.A.actions, 1, 'raw dispatch did not start within the bounded fixture schedule');
      f.expire(); release(); await pending; assert.equal(f.calls.A.actions, 1);
    });
  }
  return observations;
}

/** Negative controls remove one SDK capture comparison at a time. Each run must
 * fail at resolve itself before the raw provider guard can hide the omission. */
export async function registryControls(sdk, adapter) {
  const outcomes = {};
  for (const [name, field] of [['network', 'network'], ['epoch', 'epoch'], ['permissions', 'wallet']]) {
    class OmittedCaptureDimension extends sdk.WalletSessionRegistry {
      constructor(capture, options) {
        let first;
        super(() => { const current = capture(); first ??= current; return { ...current, [field]: first[field] }; }, options);
      }
    }
    await assert.rejects(() => exercise({ ...sdk, WalletSessionRegistry: OmittedCaptureDimension }, adapter),
      error => error.message.includes('[' + name + '] Missing expected exception'),
      'Omitting ' + name + ' must fail at isolated resolve');
    outcomes[name] = 'REJECTED_AT_RESOLVE';
  }
  return outcomes;
}
