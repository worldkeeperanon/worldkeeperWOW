import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { MemoryRepository } from '../src/main/memory/memoryRepository'
import type { MemoryFields, MemoryKind } from '../src/shared/types'

/** Bulk actions: Approve all, Reject all, Remove all and Restore all. */
describe('bulk actions', () => {
  let root: string
  let universes: UniverseManager
  let memory: MemoryRepository

  const importFile = (fileName: string, items: Array<{ kind: MemoryKind; fields: MemoryFields }>) =>
    memory.addImportProposals(
      { fileName, format: 'lorebook', rawJson: '{}' },
      items.map((i) => ({ ...i, excerpt: 'from the file' }))
    )
  const lore = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'lore' as const, fields: { title: `Entry ${i}`, content: 'Text.' } }))

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'worldkeeper-bulk-'))
    universes = new UniverseManager(join(root, 'Universes'))
    memory = new MemoryRepository(() => universes.requireOpenDatabase())
    const u = await universes.create({ name: 'Bulk', description: '' })
    await universes.open(u.id)
  })
  afterEach(() => {
    universes.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('rejects every suggestion from one imported file and leaves the others waiting', () => {
    importFile('big.json', lore(300))
    importFile('small.json', lore(2))
    const big = memory.listProposals().filter((p) => p.importName === 'big.json')
    expect(big).toHaveLength(300)
    expect(new Set(big.map((p) => p.importId)).size).toBe(1)

    expect(memory.rejectMany(big.map((p) => p.id))).toEqual({ done: 300, failed: 0, firstError: null })
    const left = memory.listProposals()
    expect(left.map((p) => p.importName)).toEqual(['small.json', 'small.json'])
    expect(memory.pendingCount()).toBe(2)
    // Kept in Reviewed, with a note saying how.
    const reviewed = memory.listProposals(true)
    expect(reviewed).toHaveLength(200) // the Reviewed tab shows the latest 200
    expect(reviewed[0]).toMatchObject({ status: 'rejected', reviewNote: 'Rejected with Reject all' })
    // Doing it again changes nothing.
    expect(memory.rejectMany(big.map((p) => p.id)).done).toBe(0)
  })

  it('approves characters before facts about them, and leaves what cannot be saved waiting', () => {
    importFile('rpg.json', [
      { kind: 'relationship', fields: { from: 'Mira', relation: 'sister of', to: 'Tomas' } },
      { kind: 'relationship', fields: { from: 'Mira', relation: 'rival of', to: 'Nobody' } },
      { kind: 'character', fields: { name: 'Tomas', summary: 'A smith.' } },
      { kind: 'character', fields: { name: 'Mira', summary: 'A sorcerer.' } }
    ])
    // Pass them in the "wrong" order on purpose: characters must still go first.
    const ids = memory
      .listProposals()
      .sort((a, b) => (a.kind === 'relationship' ? -1 : 1) - (b.kind === 'relationship' ? -1 : 1))
      .map((p) => p.id)
    const result = memory.approveMany(ids)
    expect(result.done).toBe(3)
    expect(result.failed).toBe(1)
    expect(result.firstError).toMatch(/Nobody/)
    const world = memory.worldMemory()
    expect(world.characters.map((c) => c.title)).toEqual(['Mira', 'Tomas'])
    expect(world.relationships).toHaveLength(1)
    expect(memory.listProposals().map((p) => p.fields.to)).toEqual(['Nobody'])
  })

  it('removes many memories to the Removed tab and restores them, with history for each', () => {
    importFile('big.json', lore(5))
    memory.approveMany(memory.listProposals().map((p) => p.id))
    const entries = memory.worldMemory().lore
    expect(entries).toHaveLength(5)
    expect(entries[0].sources[0]).toMatchObject({ importName: 'big.json' })
    expect(entries[0].sources[0].importId).toBeTruthy()

    const items = entries.map((r) => ({ kind: r.kind, id: r.id }))
    expect(memory.setRemovedMany(items, true).done).toBe(5)
    expect(memory.worldMemory().lore).toHaveLength(0)
    expect(memory.removedMemory().lore).toHaveLength(5)
    // Already removed: skipped, not an error.
    expect(memory.setRemovedMany(items, true).done).toBe(0)

    const db = universes.requireOpenDatabase()
    const archived = db.prepare("SELECT COUNT(*) AS n FROM record_history WHERE change_type = 'archive'").get() as { n: number }
    expect(archived.n).toBe(5)

    expect(memory.setRemovedMany(items, false).done).toBe(5)
    expect(memory.worldMemory().lore).toHaveLength(5)
    expect(memory.removedMemory().lore).toHaveLength(0)
  })
})
