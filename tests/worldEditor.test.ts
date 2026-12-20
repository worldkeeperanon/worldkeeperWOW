import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { MemoryRepository } from '../src/main/memory/memoryRepository'
import { WorldEditor } from '../src/main/memory/worldEditor'

let root: string
let universes: UniverseManager
let editor: WorldEditor
let repo: MemoryRepository

const db = () => universes.requireOpenDatabase()
const count = (sql: string, ...p: string[]) => Number((db().prepare(sql).get(...p) as { n: number }).n)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-editor-'))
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

describe('adding memories by hand', () => {
  it('saves straight to the world with an "Added by you" source and a history entry', () => {
    const id = editor.add('character', { name: 'Aurel Corvin', aliases: 'Corvin, Aurel Corvin', summary: 'The strongest sorcerer.' })
    const world = repo.worldMemory()
    expect(world.characters).toHaveLength(1)
    expect(world.characters[0].sources).toEqual([expect.objectContaining({ byYou: true, excerpt: 'Added by you' })])
    expect(world.characters[0].keywords).toEqual(['Corvin'])
    expect(count(`SELECT COUNT(*) AS n FROM record_history WHERE record_id = ? AND changed_by = 'user'`, id)).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM memory_proposals')).toBe(0)
  })

  it('refuses a second character with the same name, and empty required boxes', () => {
    editor.add('character', { name: 'Tobin Marsh' })
    expect(() => editor.add('character', { name: 'tobin marsh' })).toThrow(/already saved/)
    expect(() => editor.add('lore', { title: 'Spirit energy', content: '' })).toThrow(/Fill in "Text"/)
  })

  it('adds every kind, linking names that exist', () => {
    editor.add('character', { name: 'Tobin Marsh' })
    editor.add('faction', { name: 'Tokyo Thornfield High', type: 'school' })
    editor.add('location', { name: 'Tokyo' })
    editor.add('location', { name: 'Thornfield High campus', inside: 'Tokyo' })
    editor.add('relationship', { from: 'Tobin Marsh', relation: 'student at', to: 'Tokyo Thornfield High' })
    editor.add('event', { title: 'Tobin eats a finger', where: 'Tokyo', participants: 'Tobin Marsh, Morvane' })
    editor.add('world_state', { subject: 'world', key: 'season', value: 'summer' })
    editor.add('knowledge', { character: 'Tobin Marsh', belief: 'Morvane can be contained', accurate: 'unknown' })
    editor.add('lore', { title: 'Spirit energy', content: 'Energy born from negative emotion.', keywords: 'curse, energy' })
    const w = repo.worldMemory()
    expect(w.locations.find((l) => l.title === 'Thornfield High campus')?.subtitle).toContain('inside Tokyo')
    expect(w.relationships[0].title).toBe('Tobin Marsh → student at → Tokyo Thornfield High')
    expect(w.events[0].body).toContain('With: Morvane')
    expect(w.worldState[0].body).toBe('summer')
    expect(w.knowledge).toHaveLength(1)
    expect(w.lore[0].keywords).toEqual(['curse', 'energy'])
    expect(() => editor.add('relationship', { from: 'Nobody', relation: 'x', to: 'Tobin Marsh' })).toThrow(/not in this world yet/)
  })
})

describe('editing memories', () => {
  it('changes a character in place and keeps the old version in history', () => {
    const id = editor.add('character', { name: 'Wren', summary: 'A first-year.' })
    expect(editor.edit('character', id, { name: 'Wren Holloway', aliases: 'Wren', summary: 'Uses the Twelve Lanterns.' })).toBe(id)
    expect(repo.worldMemory().characters[0].title).toBe('Wren Holloway')
    const history = editor.historyOf('character', id)
    expect(history.map((h) => [h.change, h.by])).toEqual([
      ['update', 'you'],
      ['create', 'you']
    ])
    expect(history[1].fields?.summary).toBe('A first-year.')
    expect(repo.worldMemory().characters[0].sources.map((s) => s.excerpt)).toEqual(['Added by you', 'Edited by you'])
  })

  it('refuses no-op edits, name clashes and place loops', () => {
    const a = editor.add('location', { name: 'Tokyo' })
    const b = editor.add('location', { name: 'Lanternside', inside: 'Tokyo' })
    expect(() => editor.edit('location', b, editor.fields('location', b))).toThrow(/Nothing was changed/)
    expect(() => editor.edit('location', b, { name: 'Tokyo' })).toThrow(/already called/)
    expect(() => editor.edit('location', a, { name: 'Tokyo', inside: 'Lanternside' })).toThrow(/cannot be inside/)
  })

  it('folds notes from later approvals into the summary', () => {
    const id = editor.add('faction', { name: 'Ashdown clan', summary: 'Old family.' })
    db().prepare(`UPDATE factions SET details = '{"memoryNotes":["Hates Kestrel."]}' WHERE id = ?`).run(id)
    expect(editor.fields('faction', id).summary).toBe('Old family.\n\nHates Kestrel.')
    editor.edit('faction', id, { name: 'Ashdown clan', summary: 'Old family. Hates Kestrel.' })
    expect(repo.worldMemory().factions[0].notes).toEqual([])
  })

  it('saves an edited event as a new version, keeping order, sources and the old event', () => {
    const first = editor.add('event', { title: 'Arrival' })
    const second = editor.add('event', { title: 'Lanternside incident', when: 'October 31' })
    editor.add('event', { title: 'Aftermath' })
    const newId = editor.edit('event', second, { title: 'The Lanternside Incident', when: 'October 31' })
    expect(newId).not.toBe(second)
    expect(repo.worldMemory().events.map((e) => e.title)).toEqual(['Arrival', 'The Lanternside Incident', 'Aftermath'])
    expect(db().prepare('SELECT status, superseded_by_event_id AS s FROM events WHERE id = ?').get(second)).toEqual({
      status: 'superseded',
      s: newId
    })
    const history = editor.historyOf('event', newId)
    expect(history.map((h) => h.title)).toEqual(['The Lanternside Incident', 'Lanternside incident'])
    expect(repo.worldMemory().events[1].sources.map((s) => s.excerpt)).toEqual(['Added by you', 'Edited by you'])
    expect(() => editor.edit('event', second, { title: 'x' })).toThrow(/old version/)
    expect(first).toBeTruthy()
  })

  it('saves edited world facts and knowledge as new versions', () => {
    editor.add('character', { name: 'Rosalind' })
    const fact = editor.add('world_state', { subject: 'world', key: 'season', value: 'summer' })
    const factNew = editor.edit('world_state', fact, { subject: 'world', key: 'season', value: 'autumn' })
    const w = repo.worldMemory()
    expect(w.worldState).toHaveLength(1)
    expect(w.worldState[0].body).toBe('autumn')
    expect(w.worldState[0].history?.map((h) => h.value)).toEqual(['summer'])
    expect(editor.historyOf('world_state', factNew)).toHaveLength(2)

    const k = editor.add('knowledge', { character: 'Rosalind', belief: 'Tobin is dead' })
    const kNew = editor.edit('knowledge', k, { character: 'Rosalind', belief: 'Tobin is dead', accurate: 'no' })
    expect(repo.worldMemory().knowledge.map((x) => x.id)).toEqual([kNew])
  })

  it('lets an old version be used again, without erasing anything', () => {
    const id = editor.add('lore', { title: 'Domain', content: 'v1' })
    editor.edit('lore', id, { title: 'Domain', content: 'v2' })
    const old = editor.historyOf('lore', id)[1].fields!
    editor.edit('lore', id, old)
    expect(repo.worldMemory().lore[0].body).toBe('v1')
    expect(editor.historyOf('lore', id)).toHaveLength(3)
  })

  it('refuses to edit a removed memory', () => {
    const id = editor.add('character', { name: 'Garrick' })
    repo.removeRecord('character', id)
    expect(() => editor.edit('character', id, { name: 'Garrick Holloway' })).toThrow(/Restore it/)
    expect(editor.historyOf('character', id).map((h) => h.change)).toEqual(['archive', 'create'])
  })
})
