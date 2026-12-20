import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { UniverseManager } from '../src/main/universes/universeManager'
import { MemoryRepository } from '../src/main/memory/memoryRepository'
import { WorldEditor } from '../src/main/memory/worldEditor'
import type { MemoryKind } from '../src/shared/types'

let root: string
let universes: UniverseManager
let editor: WorldEditor
let repo: MemoryRepository

const db = () => universes.requireOpenDatabase()
const count = (sql: string, ...p: string[]) => Number((db().prepare(sql).get(...p) as { n: number }).n)
const removedCount = () => Object.values(repo.removedMemory()).reduce((n, list) => n + list.length, 0)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-purge-'))
  universes = new UniverseManager(join(root, 'Universes'))
  const u = await universes.create({ name: 'Thornfield', description: '' })
  await universes.open(u.id)
  editor = new WorldEditor(db)
  repo = new MemoryRepository(db)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('Delete forever', () => {
  it('erases removed memories of every kind, and their sources', () => {
    const items: Array<{ kind: MemoryKind; id: string }> = [
      { kind: 'lore', id: editor.add('lore', { title: 'Spirit energy', content: 'Negative emotion.' }) },
      { kind: 'event', id: editor.add('event', { title: 'A fight', where: '', participants: '' }) },
      { kind: 'world_state', id: editor.add('world_state', { subject: 'world', key: 'season', value: 'summer' }) },
      { kind: 'thread', id: editor.add('thread', { title: 'Who sent the letter?' }) }
    ]
    // An edit makes an older version of the event and the world fact; those go too.
    items[1].id = editor.edit('event', items[1].id, { title: 'A big fight', where: '', participants: '' })
    items[2].id = editor.edit('world_state', items[2].id, { subject: 'world', key: 'season', value: 'winter' })
    repo.setRemovedMany(items, true)
    expect(removedCount()).toBe(4)

    expect(repo.deleteForever(items)).toEqual({ done: 4, kept: [] })
    expect(removedCount()).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM events')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM world_state')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM lore_entries')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM source_refs')).toBe(0)
    // The permanent history log is untouched.
    expect(count('SELECT COUNT(*) AS n FROM record_history')).toBeGreaterThan(4)
  })

  it('only deletes memories that are removed', () => {
    const id = editor.add('lore', { title: 'Domains', content: 'Barriers.' })
    expect(repo.deleteForever([{ kind: 'lore', id }])).toEqual({ done: 0, kept: [{ kind: 'lore', id, reason: 'not-removed' }] })
    expect(repo.worldMemory().lore).toHaveLength(1)
  })

  it('takes facts about a deleted character with it, but keeps events and what others know about them', () => {
    const garrick = editor.add('character', { name: 'Garrick' })
    editor.add('character', { name: 'Wren' })
    editor.add('location', { name: 'Tokyo' })
    editor.add('relationship', { from: 'Garrick', relation: 'father of', to: 'Wren' })
    editor.add('knowledge', { character: 'Garrick', belief: 'Wren is safe', accurate: 'unknown' })
    editor.add('world_state', { subject: 'Garrick', key: 'health', value: 'fine' })
    const eventId = editor.add('event', { title: 'Garrick fights', where: 'Tokyo', participants: 'Garrick, Wren' })
    const known = editor.add('knowledge', { character: 'Wren', belief: 'His father left', accurate: 'true', about: 'Garrick' })
    repo.removeRecord('character', garrick)

    expect(repo.deleteForever([{ kind: 'character', id: garrick }]).done).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM characters WHERE id = ?', garrick)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM relationships')).toBe(0)
    expect(count("SELECT COUNT(*) AS n FROM world_state WHERE subject_type = 'character'")).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM character_knowledge WHERE character_id = ?', garrick)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM events WHERE id = ?', eventId)).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM event_participants WHERE entity_id = ?', garrick)).toBe(0)
    const left = db().prepare('SELECT subject_type, subject_id FROM character_knowledge WHERE id = ?').get(known) as Record<string, unknown>
    expect(left).toEqual({ subject_type: 'fact', subject_id: null })
    // The foreign keys still all hold.
    expect(db().prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('never deletes a character with pictures, a place with backgrounds, a persona or one a chat uses', () => {
    const painted = editor.add('character', { name: 'Corvin' })
    const binned = editor.add('character', { name: 'Varek' })
    const place = editor.add('location', { name: 'Lanternside' })
    const persona = editor.add('character', { name: 'Sage' })
    const carded = editor.add('character', { name: 'Card' })
    const plain = editor.add('character', { name: 'Nobody special' })
    const d = db()
    d.prepare("INSERT INTO images (id, character_id, file) VALUES (?, ?, 'a.png')").run(randomUUID(), painted)
    d.prepare("INSERT INTO images (id, character_id, file, deleted_at) VALUES (?, ?, 'b.png', 'x')").run(randomUUID(), binned)
    d.prepare("INSERT INTO backgrounds (id, location_id, file) VALUES (?, ?, 'c.png')").run(randomUUID(), place)
    d.prepare('UPDATE characters SET is_persona = 1 WHERE id = ?').run(persona)
    d.prepare("INSERT INTO conversations (id, title, character_id) VALUES (?, 'Old chat', ?)").run(randomUUID(), carded)
    const items: Array<{ kind: MemoryKind; id: string }> = [
      { kind: 'character', id: painted },
      { kind: 'character', id: binned },
      { kind: 'location', id: place },
      { kind: 'character', id: persona },
      { kind: 'character', id: carded },
      { kind: 'character', id: plain }
    ]
    repo.setRemovedMany(items, true)
    const removed = repo.removedMemory()
    expect(removed.characters.filter((c) => c.hasPictures).map((c) => c.title).sort()).toEqual(['Corvin', 'Varek'])
    expect(removed.locations[0].hasPictures).toBe(true)

    const result = repo.deleteForever(items)
    expect(result.done).toBe(1)
    expect(result.kept).toEqual([
      { kind: 'character', id: painted, reason: 'pictures' },
      { kind: 'character', id: binned, reason: 'pictures' },
      { kind: 'location', id: place, reason: 'pictures' },
      { kind: 'character', id: persona, reason: 'persona' },
      { kind: 'character', id: carded, reason: 'chat' }
    ])
    expect(count('SELECT COUNT(*) AS n FROM images')).toBe(2)
    expect(count('SELECT COUNT(*) AS n FROM backgrounds')).toBe(1)
    expect(removedCount()).toBe(5)
  })

  it('closes suggestions still waiting to change a deleted memory', () => {
    const id = editor.add('lore', { title: 'Vows', content: 'Binding.' })
    db()
      .prepare(
        `INSERT INTO memory_proposals (id, change_type, target_table, target_id, payload, kind) VALUES (?, 'update', 'lore_entries', ?, '{}', 'lore')`
      )
      .run(randomUUID(), id)
    repo.removeRecord('lore', id)
    repo.deleteForever([{ kind: 'lore', id }])
    expect(count("SELECT COUNT(*) AS n FROM memory_proposals WHERE status = 'superseded'")).toBe(1)
  })

  it('is refused outside Delete forever: events and world state stay protected', () => {
    const id = editor.add('event', { title: 'Something', where: '', participants: '' })
    expect(() => db().prepare('DELETE FROM events WHERE id = ?').run(id)).toThrow(/Delete forever/)
  })
})

describe('the World database totals', () => {
  it('count only what is in use, not removed memories or older versions', async () => {
    const garrick = editor.add('character', { name: 'Garrick' })
    editor.add('character', { name: 'Wren' })
    editor.add('relationship', { from: 'Garrick', relation: 'father of', to: 'Wren' })
    const fact = editor.add('world_state', { subject: 'world', key: 'season', value: 'summer' })
    editor.edit('world_state', fact, { subject: 'world', key: 'season', value: 'winter' })
    const lore = editor.add('lore', { title: 'Old lore', content: 'Gone.' })
    editor.add('lore', { title: 'New lore', content: 'Here.' })
    repo.removeRecord('character', garrick)
    repo.removeRecord('lore', lore)

    const counts = (await universes.describeOpen()).tableCounts
    expect(counts.characters).toBe(1)
    expect(counts.relationships).toBe(0) // hidden with Garrick, as on the Relationships tab
    expect(counts.world_state).toBe(1)
    expect(counts.lore_entries).toBe(1)
  })
})
