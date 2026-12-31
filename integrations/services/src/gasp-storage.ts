import { readFileSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { Transaction } from '@bsv/sdk'
import { OverlayGASPStorage } from '@bsv/overlay/GASP/OverlayGASPStorage.ts'

const manifest = findPackageJSON('@bsv/overlay', import.meta.url)
if (!manifest) throw new Error('Missing @bsv/overlay package metadata')
export const usesPinnedTraversal = JSON.parse(readFileSync(manifest, 'utf8')).version === '2.7.0'

/** The pinned 2.7.0 traversal replays a transaction once per referenced outpoint.
 * Limit the workaround to that exact implementation. Newer engines own graph
 * ordering, parent hydration, admission and conflict detection end to end. */
export function createGASPStorage(topic: string, engine: OverlayGASPStorage['engine']): OverlayGASPStorage {
  const storage = new OverlayGASPStorage(topic, engine)
  if (usesPinnedTraversal) {
    const legacy = storage as unknown as { computeOrderedBEEFsForGraph(graphID: string): number[][] }
    const ordered = legacy.computeOrderedBEEFsForGraph.bind(storage)
    legacy.computeOrderedBEEFsForGraph = graphID => {
      const seen = new Set<string>()
      return ordered(graphID).filter(beef => {
        const id = Transaction.fromBEEF(beef).id('hex')
        if (seen.has(id)) return false
        seen.add(id)
        return true
      })
    }
  }
  return storage
}
