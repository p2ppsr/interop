import test from 'node:test'
import assert from 'node:assert/strict'
import { Transaction, LockingScript, MerklePath, UnlockingScript } from '@bsv/sdk'
import { createGASPStorage, usesPinnedTraversal } from '../src/gasp-storage.js'

// LAB_SELF_TEST_ONLY. Each graph uses local fixtures and a controlled proof root.
const topic = 'tm_test'
const output = (satoshis: number) => ({ satoshis, lockingScript: LockingScript.fromASM('OP_TRUE') })
const input = (tx: Transaction, sourceOutputIndex = 0) => ({
  sourceTXID: tx.id('hex'), sourceOutputIndex, unlockingScript: new UnlockingScript([])
})
const point = (tx: Transaction, index = 0) => `${tx.id('hex')}.${index}`

function graph(stored?: 'spent' | 'unspent') {
  const parent = new Transaction(1, [], [output(10)], 0)
  parent.merklePath = new MerklePath(80, [[{ offset: 0, hash: 'a1'.repeat(32) }, { offset: 1, hash: parent.id('hex'), txid: true }]])
  const rootHash = parent.merklePath.computeRoot(parent.id('hex'))
  const admitted: string[] = [], submitted: Transaction[] = [], previous: number[][] = []
  const storage = createGASPStorage(topic, {
    chainTracker: {
      isValidRootForHeight: async (root: string, height: number) => height === 80 && root === rootHash,
      currentHeight: async () => 900
    },
    storage: {
      findOutput: async (txid: string, outputIndex: number, name: string) =>
        stored && txid === parent.id('hex') && outputIndex === 0 && name === topic
          ? { txid, outputIndex, topic, spent: stored === 'spent', beef: parent.toBEEF() }
          : undefined
    },
    managers: { [topic]: {
      identifyAdmissibleOutputs: async (beef: number[], coins: number[]) => {
        const tx = Transaction.fromBEEF(beef)
        admitted.push(tx.id('hex'))
        previous.push(coins)
        return { outputsToAdmit: tx.outputs.map((_, i) => i), coinsToRetain: [] }
      }
    } },
    submit: async ({ beef }: { beef: number[] }) => { submitted.push(Transaction.fromBEEF(beef)) }
  } as unknown as Parameters<typeof createGASPStorage>[1])
  const append = (tip: Transaction, tx: Transaction, index = 0, spentBy?: string) =>
    storage.appendToGraph({ graphID: point(tip), rawTx: tx.toHex(), outputIndex: index, proof: tx.merklePath?.toHex() }, spentBy)
  return { parent, storage, append, admitted, submitted, previous }
}

test('two outpoints of one transaction replay that transaction once', async () => {
  const { parent, storage, append, admitted, submitted } = graph()
  const split = new Transaction(1, [input(parent)], [output(4), output(5)], 0)
  const tip = new Transaction(1, [input(split), input(split, 1)], [output(8)], 0)
  await append(tip, tip)
  await append(tip, split, 0, point(tip))
  await append(tip, split, 1, point(tip))
  await append(tip, parent, 0, point(split))
  await storage.validateGraphAnchor(point(tip))
  await storage.finalizeGraph(point(tip))
  const expected = [parent, split, tip].map(tx => tx.id('hex'))
  assert.deepEqual(admitted, expected)
  assert.deepEqual(submitted.map(tx => tx.id('hex')), expected)
})

test('distinct transactions spending the same outpoint are rejected before submission', async () => {
  const { parent, storage, append, submitted } = graph()
  const first = new Transaction(1, [input(parent)], [output(5)], 0)
  const second = new Transaction(1, [input(parent)], [output(4)], 0)
  const tip = new Transaction(1, [input(first), input(second)], [output(8)], 0)
  await append(tip, tip)
  await append(tip, first, 0, point(tip))
  await append(tip, second, 0, point(tip))
  await append(tip, parent, 0, point(first))
  await assert.rejects(storage.validateGraphAnchor(point(tip)), /conflicting spend/)
  assert.deepEqual(submitted, [])
})

test('missing parent without a stored copy fails closed', async () => {
  const { parent, storage, append, submitted } = graph()
  const tip = new Transaction(1, [input(parent)], [output(9)], 0)
  await append(tip, tip)
  await assert.rejects(storage.validateGraphAnchor(point(tip)), /Required input node/)
  assert.deepEqual(submitted, [])
})

for (const state of ['unspent', 'spent'] as const) {
  test(`omitted ${state} parent follows the installed storage contract`, async () => {
    const { parent, storage, append, previous, submitted } = graph(state)
    const tip = new Transaction(1, [input(parent)], [output(9)], 0)
    await append(tip, tip)
    if (usesPinnedTraversal) {
      await assert.rejects(storage.validateGraphAnchor(point(tip)), /Required input node/)
      assert.deepEqual(submitted, [])
      return
    }
    await storage.validateGraphAnchor(point(tip))
    await storage.finalizeGraph(point(tip))
    assert.deepEqual(previous, state === 'spent' ? [[]] : [[0]])
    assert.equal(submitted.length, 1)
    assert.equal(submitted[0].id('hex'), tip.id('hex'))
    assert.equal(submitted[0].inputs[0].sourceTransaction?.id('hex'), parent.id('hex'))
  })
}
