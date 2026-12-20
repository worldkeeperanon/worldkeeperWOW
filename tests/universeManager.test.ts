import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { UniverseManager, DATABASE_FILE, CONFIG_FILE } from '../src/main/universes/universeManager'
import { LATEST_SCHEMA_VERSION } from '../src/main/database/migrations'

let root: string
let manager: UniverseManager

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-test-'))
  manager = new UniverseManager(root)
})

afterEach(() => {
  manager.close()
  rmSync(root, { recursive: true, force: true })
})

describe('UniverseManager', () => {
  it('creates a universe with its own folder, config and database', async () => {
    const u = await manager.create({ name: '  Aether  ', description: 'Sky islands' })
    expect(u.name).toBe('Aether')
    const folder = join(root, u.id)
    expect(existsSync(join(folder, CONFIG_FILE))).toBe(true)
    expect(existsSync(join(folder, DATABASE_FILE))).toBe(true)
    const config = JSON.parse(readFileSync(join(folder, CONFIG_FILE), 'utf8'))
    expect(config.id).toBe(u.id)

    const db = new DatabaseSync(join(folder, DATABASE_FILE))
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
      (r) => r.name
    )
    for (const t of ['characters', 'locations', 'factions', 'relationships', 'events', 'world_state',
      'character_knowledge', 'conversations', 'messages', 'memory_proposals', 'lore_entries', 'source_refs']) {
      expect(tables).toContain(t)
    }
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(
      LATEST_SCHEMA_VERSION
    )
    expect((db.prepare("SELECT value FROM meta WHERE key='universe_id'").get() as { value: string }).value).toBe(u.id)
    db.close()
  })

  it('rejects an empty name', async () => {
    await expect(manager.create({ name: '   ', description: '' })).rejects.toThrow(/name/)
  })

  it('lists, updates, opens and closes universes', async () => {
    const a = await manager.create({ name: 'A', description: '' })
    const b = await manager.create({ name: 'B', description: '' })
    expect((await manager.list()).map((u) => u.id).sort()).toEqual([a.id, b.id].sort())

    await manager.update({ id: a.id, name: 'A2', description: 'new' })
    const info = await manager.open(a.id)
    expect(info.name).toBe('A2')
    expect(info.tableCounts.characters).toBe(0)
    expect(manager.openUniverseId).toBe(a.id)

    // Opening another universe closes the first: only one is ever open.
    await manager.open(b.id)
    expect(manager.openUniverseId).toBe(b.id)
    manager.close()
    expect(manager.openUniverseId).toBeNull()
    expect(() => manager.requireOpenDatabase()).toThrow(/No universe is open/)
  })

  it('keeps data isolated between universes', async () => {
    const a = await manager.create({ name: 'A', description: '' })
    const b = await manager.create({ name: 'B', description: '' })
    await manager.open(a.id)
    manager.requireOpenDatabase().prepare("INSERT INTO characters (id, name) VALUES ('c1', 'Mira')").run()
    expect((await manager.describeOpen()).tableCounts.characters).toBe(1)
    await manager.open(b.id)
    expect((await manager.describeOpen()).tableCounts.characters).toBe(0)
  })

  it('refuses to open a database that belongs to another universe', async () => {
    const a = await manager.create({ name: 'A', description: '' })
    const b = await manager.create({ name: 'B', description: '' })
    copyFileSync(join(root, a.id, DATABASE_FILE), join(root, b.id, DATABASE_FILE))
    await expect(manager.open(b.id)).rejects.toThrow(/different universe/)
    expect(manager.openUniverseId).toBeNull()
  })

  it('deletes a universe (closing it first if open)', async () => {
    const a = await manager.create({ name: 'A', description: '' })
    await manager.open(a.id)
    await manager.delete(a.id)
    expect(manager.openUniverseId).toBeNull()
    expect(existsSync(join(root, a.id))).toBe(false)
    expect(await manager.list()).toEqual([])
  })

  it('rejects ids that could escape the universes folder', async () => {
    await expect(manager.open('..\\..\\Windows')).rejects.toThrow(/Invalid universe id/)
  })

  it('protects events and world state from deletion and rewriting', async () => {
    const a = await manager.create({ name: 'A', description: '' })
    await manager.open(a.id)
    const db = manager.requireOpenDatabase()
    db.prepare("INSERT INTO events (id, title) VALUES ('e1', 'The fall of the tower')").run()
    expect(() => db.prepare("DELETE FROM events WHERE id='e1'").run()).toThrow(/only be deleted with Delete forever/)
    expect(() => db.prepare("UPDATE events SET title='x' WHERE id='e1'").run()).toThrow(/cannot be rewritten/)
    // Marking an event as superseded is allowed.
    db.prepare("INSERT INTO events (id, title) VALUES ('e2', 'The tower was sabotaged')").run()
    db.prepare("UPDATE events SET status='superseded', superseded_by_event_id='e2' WHERE id='e1'").run()

    db.prepare("INSERT INTO world_state (id, subject_type, key, value) VALUES ('w1', 'world', 'season', '\"winter\"')").run()
    expect(() =>
      db.prepare("INSERT INTO world_state (id, subject_type, key, value) VALUES ('w2', 'world', 'season', '\"spring\"')").run()
    ).toThrow(/UNIQUE/)
    expect(() => db.prepare("UPDATE world_state SET value='\"spring\"' WHERE id='w1'").run()).toThrow(/cannot be rewritten/)
  })
})
