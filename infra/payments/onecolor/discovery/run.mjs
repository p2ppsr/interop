// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. All routes are local functions, with ephemeral loopback MongoDB.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { MongoMemoryServer } from 'mongodb-memory-server-core'
import { MongoClient } from 'mongodb'
import {
  CompletedProtoWallet,
  PrivateKey,
  OverlayAdminTokenTemplate,
  P2PKH,
  Transaction,
  LookupResolver,
  SHIPBroadcaster,
  UnlockingScript,
  MerklePath,
} from '@bsv/sdk'
import {
  SHIPTopicManager,
  SHIPStorage,
  SHIPLookupService,
  SLAPTopicManager,
  SLAPStorage,
  SLAPLookupService,
} from '@bsv/overlay-discovery-services'
import { dependencies, receipt, verify } from './verify.mjs'

const [file] = process.argv.slice(2)
assert.ok(file, 'Expected a new output file')
const mongoBinary = process.env.MONGOMS_SYSTEM_BINARY
assert.ok(
  mongoBinary && isAbsolute(mongoBinary),
  'Set MONGOMS_SYSTEM_BINARY to a local MongoDB executable',
)
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false'
for (const [name, version] of Object.entries(dependencies)) {
  const installed = JSON.parse(
    readFileSync(new URL('node_modules/' + name + '/package.json', import.meta.url)),
  )
  assert.equal(installed.version, version)
}
globalThis.fetch = () => {
  throw new Error('Remote transport disabled')
}
const mongod = await MongoMemoryServer.create({
  instance: { ip: '127.0.0.1' },
  binary: { systemBinary: mongoBinary, version: '8.3.16' },
})
const client = new MongoClient(mongod.getUri(), { serverSelectionTimeoutMS: 3000 })
const topic = 'tm_color_' + 'a1'.repeat(32) + '_0'
const service = 'ls_color_' + 'a1'.repeat(32) + '_0'
const provider = ['https://alpha.example', 'https://beta.example']
const tracker = 'https://tracker.example',
  directory = 'https://directory.example'
const rows = []
let height = 24000
function funding(key) {
  const tx = new Transaction(
    1,
    [
      {
        sourceTXID: '00'.repeat(32),
        sourceOutputIndex: 0xffffffff,
        unlockingScript: new UnlockingScript([{ op: 81 }]),
        sequence: 0xffffffff,
      },
    ],
    [{ satoshis: 2000, lockingScript: new P2PKH().lock(key.toAddress()) }],
    0,
  )
  tx.merklePath = MerklePath.fromCoinbaseTxidAndHeight(tx.id('hex'), height++)
  return tx
}
try {
  await client.connect()
  const { version: mongoVersion } = await client.db().admin().serverInfo()
  assert.equal(mongoVersion, '8.3.16')
  const started = performance.now()
  for (const amount of [1000, 2, 1]) {
    const db = client.db('test' + amount)
    const SHIP = new SHIPStorage(db),
      SLAP = new SLAPStorage(db)
    await Promise.all([SHIP.ensureIndexes(), SLAP.ensureIndexes()])
    const wrappers = {
      SHIP: [new SHIPTopicManager(), new SHIPLookupService(SHIP), 'tm_ship'],
      SLAP: [new SLAPTopicManager(), new SLAPLookupService(SLAP), 'tm_slap'],
    }
    const outputs = new Map(),
      retire = []
    const adlog = []
    const add = async (protocol, host, label, quantity) => {
      const [manager, index, name] = wrappers[protocol]
      const key = PrivateKey.fromRandom()
      const template = new OverlayAdminTokenTemplate(new CompletedProtoWallet(key))
      const lockingScript = await template.lock(protocol, host, label)
      const tx = new Transaction(
        1,
        [
          {
            sourceTransaction: funding(key),
            sourceOutputIndex: 0,
            sequence: 0xffffffff,
            unlockingScriptTemplate: new P2PKH().unlock(key),
          },
        ],
        [{ satoshis: quantity, lockingScript }],
        0,
      )
      await tx.sign()
      assert.equal(await tx.verify('scripts only'), true)
      const beef = tx.toBEEF()
      const decision = await manager.identifyAdmissibleOutputs(beef, [])
      assert.deepEqual(decision.outputsToAdmit, [0])
      const ref = { txid: tx.id('hex'), outputIndex: 0, topic: name }
      await index.outputAdmittedByTopic({ ...ref, mode: 'locking-script', lockingScript })
      outputs.set(ref.txid, beef)
      adlog.push([protocol, quantity])
      const withdraw = async () => {
        const spent = new Transaction(
          1,
          [
            {
              sourceTransaction: tx,
              sourceOutputIndex: 0,
              sequence: 0xffffffff,
              unlockingScriptTemplate: template.unlock(protocol),
            },
          ],
          [{ lockingScript: new P2PKH().lock(key.toAddress()), satoshis: 1 }],
          0,
        )
        await spent.sign()
        assert.equal(await spent.verify('scripts only'), true)
        assert.deepEqual(await manager.identifyAdmissibleOutputs(spent.toBEEF(), [0]), {
          outputsToAdmit: [],
          coinsToRetain: [],
        })
        await index.outputSpent({ ...ref, mode: 'none' })
        outputs.delete(ref.txid)
      }
      if (label !== 'ls_ship') retire.push(withdraw)
      return withdraw
    }
    const end = await add('SLAP', directory, 'ls_ship', 1)
    for (const host of provider) {
      await add('SHIP', host, topic, amount)
      await add('SLAP', host, service, amount)
    }
    const records = async (protocol, q) => {
      const refs = await wrappers[protocol][1].lookup(q)
      return {
        type: 'output-list',
        outputs: refs.map((ref) => ({ beef: outputs.get(ref.txid), outputIndex: ref.outputIndex })),
      }
    }
    const shipQ = { service: 'ls_ship', query: { topics: [topic] } }
    const slapQ = { service: 'ls_slap', query: { service } }
    assert.equal((await records('SHIP', shipQ)).outputs.length, 2)
    assert.equal((await records('SLAP', slapQ)).outputs.length, 2)
    let trackerCalls = 0,
      online = true
    const calls = [],
      sends = []
    const sample = funding(PrivateKey.fromRandom())
    const resolver = (cache = {}) =>
      new LookupResolver({
        networkPreset: 'teratestnet',
        slapTrackers: [tracker],
        cache,
        facilitator: {
          lookup: async (host, q) => {
            if (host === tracker) {
              trackerCalls++
              return records('SLAP', q)
            }
            if (host === directory) return records('SHIP', q)
            assert.ok(provider.includes(host))
            assert.equal(q.service, service)
            calls.push(host)
            if (!online) throw new Error('Route retired')
            return { type: 'output-list', outputs: [{ beef: sample.toBEEF(), outputIndex: 0 }] }
          },
        },
      })
    const broadcaster = (r) =>
      new SHIPBroadcaster([topic], {
        networkPreset: 'teratestnet',
        resolver: r,
        facilitator: {
          send: async (host, packet) => {
            assert.ok(provider.includes(host))
            sends.push(host)
            if (!online) throw new Error('Route retired')
            return { [topic]: { outputsToAdmit: [0], coinsToRetain: [] } }
          },
        },
      })
    const ask = async (r) => {
      calls.length = 0
      trackerCalls = 0
      const res = await r.query({ service, query: {} }).catch((e) => {
        if (!/No competent/.test(e.message)) throw e
      })
      if (res?.outputs?.length) {
        assert.equal(res.outputs.length, 1)
        assert.equal(res.outputs[0].outputIndex, 0)
        assert.equal(Transaction.fromBEEF(res.outputs[0].beef).id('hex'), sample.id('hex'))
      }
      return { hosts: [...calls].sort(), trackers: trackerCalls, answers: res?.outputs?.length ?? 0 }
    }
    const submit = async (b) => {
      sends.length = 0
      const res = await b.broadcast(sample)
      return { hosts: [...sends].sort(), result: res.status }
    }
    const warm = resolver(),
      active = broadcaster(warm)
    const initial = await ask(warm),
      posted = await submit(active)
    const closedClient = resolver(),
      closedSender = broadcaster(closedClient)
    assert.deepEqual(await ask(closedClient), initial)
    assert.deepEqual(await submit(closedSender), posted)
    const cachedAt = performance.now()
    const signedWithdrawals = retire.length
    for (const remove of retire) await remove()
    assert.equal((await records('SHIP', shipQ)).outputs.length, 0)
    assert.equal((await records('SLAP', slapQ)).outputs.length, 0)
    const elapsed = () => Math.round(performance.now() - cachedAt)
    const warmLookup = await ask(warm),
      warmPost = await submit(active)
    const beforeMs = elapsed()
    const fresh = resolver()
    const cold = await ask(fresh),
      coldPost = await submit(broadcaster(fresh))
    online = false
    const retired = await ask(closedClient),
      retiredPost = await submit(closedSender)
    online = true
    const row = {
      amount,
      adlog,
      signedWithdrawals,
      initial,
      posted,
      warmLookup,
      warmPost,
      beforeMs,
      cold,
      coldPost,
      retired,
      retiredPost,
    }
    if (amount === 1) {
      // Keep the original two objects alive. No clock injection or shortened TTL.
      console.log('Waiting for both five-minute caches to expire')
      await delay(301000)
      row.afterMs = elapsed()
      row.refresh = await ask(warm)
      row.afterPost = await submit(active)
      row.next = await ask(warm)
    }
    await end()
    rows.push(row)
    console.log('observed', JSON.stringify(row))
  }
  const report = receipt({
    runtime: process.version,
    mongoVersion,
    elapsedMs: Math.round(performance.now() - started),
    rows,
  })
  writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log(verify(report))
} finally {
  await client.close()
  await mongod.stop()
}
