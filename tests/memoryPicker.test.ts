import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { MemoryRepository } from '../src/main/memory/memoryRepository'
import { pickMemories, SHORT_LINE_CHARS } from '../src/main/chat/memoryPicker'
import { buildNarratorPrompt, expressionSection, sceneNotes, SCENE_NOTES_CHARS } from '../src/main/chat/promptBuilder'
import type { MemoryKind, MemoryRecordView, WorldMemoryView } from '../src/shared/types'

function rec(kind: MemoryKind, title: string, extra: Partial<MemoryRecordView> = {}): MemoryRecordView {
  return { id: title, kind, title, subtitle: '', body: `About ${title}.`, notes: [], sources: [], createdAt: '', ...extra }
}
function world(parts: Partial<WorldMemoryView>): WorldMemoryView {
  return { characters: [], locations: [], factions: [], relationships: [], events: [], worldState: [], knowledge: [], lore: [], threads: [], ...parts }
}
const cost = (line: string) => Math.ceil(line.length / 3.5)

describe('picking memories by scene', () => {
  const big = world({
    worldState: [rec('world_state', 'World: season', { body: 'winter' }), rec('world_state', 'Corvin: mood', { related: ['Aurel Corvin'] })],
    characters: [
      rec('character', 'Aurel Corvin', { keywords: ['Corvin'] }),
      ...Array.from({ length: 50 }, (_, i) => rec('character', `Extra ${i}`, { body: 'x'.repeat(200) }))
    ],
    relationships: [
      rec('relationship', 'Aurel Corvin → mentor of → Tobin', { related: ['Aurel Corvin', 'Tobin'] }),
      rec('relationship', 'Extra 1 → rival of → Extra 2', { related: ['Extra 1', 'Extra 2'] })
    ],
    lore: [rec('lore', 'Domain Expansion', { keywords: ['domain'] }), rec('lore', 'Cursed Womb')],
    events: Array.from({ length: 20 }, (_, i) => rec('event', `Event ${i}`))
  })

  it('puts the world, what the scene mentions and what is connected to it first', () => {
    const picked = pickMemories(big, 'Corvin smirks and opens his domain.', 600, cost)
    expect(picked.relevant.slice(0, 4)).toEqual([
      '- [State] World: season: winter',
      '- [Character] Aurel Corvin (also Corvin): About Aurel Corvin.',
      '- [Lore] Domain Expansion: About Domain Expansion.',
      '- [State] Corvin: mood: About Corvin: mood.'
    ])
    expect(picked.relevant).toContain('- [Relationship] Aurel Corvin → mentor of → Tobin: About Aurel Corvin → mentor of → Tobin.')
    // The newest events count as the story so far.
    expect(picked.relevant).toContain('- [Event] Event 19: About Event 19.')
    expect(picked.relevant.join('\n')).not.toContain('Extra 1 → rival')
    // A big world does not fit: unrelated memories are the ones left out.
    expect(picked.dropped).toBeGreaterThan(0)
    expect(picked.other.length).toBeLessThan(50)
  })

  it('still sends a small world completely', () => {
    const small = world({ characters: [rec('character', 'Mira')], lore: [rec('lore', 'The River')] })
    const picked = pickMemories(small, 'Hello.', 2000, cost)
    expect(picked.relevant).toEqual([])
    expect(picked.other).toHaveLength(2)
    expect(picked.dropped).toBe(0)
  })

  it('matches whole words only', () => {
    const w = world({ lore: [rec('lore', 'Ash', { keywords: ['ash'] })] })
    expect(pickMemories(w, 'She smashed the cup.', 500, cost).relevant).toEqual([])
    expect(pickMemories(w, 'Ash falls.', 500, cost).relevant).toHaveLength(1)
  })
})

describe('removing memories', () => {
  let root: string
  let universes: UniverseManager
  let repo: MemoryRepository
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'worldkeeper-remove-'))
    universes = new UniverseManager(join(root, 'Universes'))
    repo = new MemoryRepository(() => universes.requireOpenDatabase())
    const u = await universes.create({ name: 'W', description: '' })
    await universes.open(u.id)
    const db = universes.requireOpenDatabase()
    db.prepare("INSERT INTO characters (id, name) VALUES ('c1', 'Mira'), ('c2', 'Tomas')").run()
    db.prepare(
      "INSERT INTO relationships (id, source_type, source_id, target_type, target_id, relationship_type) VALUES ('r1', 'character', 'c1', 'character', 'c2', 'sister of')"
    ).run()
    db.prepare("INSERT INTO world_state (id, subject_type, key, value) VALUES ('w1', 'world', 'season', '\"winter\"')").run()
    db.prepare("INSERT INTO events (id, title) VALUES ('e1', 'The flood')").run()
  })
  afterEach(() => {
    universes.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('hides a memory and what depends on it, keeps it, and restores it', () => {
    repo.removeRecord('character', 'c2')
    let w = repo.worldMemory()
    expect(w.characters.map((r) => r.title)).toEqual(['Mira'])
    expect(w.relationships).toHaveLength(0) // about Tomas, so hidden too
    expect(repo.removedMemory().characters[0]).toMatchObject({ title: 'Tomas' })
    expect(repo.findEntity('Tomas', ['character'])).toBeNull()

    repo.restoreRecord('character', 'c2')
    w = repo.worldMemory()
    expect(w.characters).toHaveLength(2)
    expect(w.relationships).toHaveLength(1)

    const db = universes.requireOpenDatabase()
    const history = db.prepare("SELECT change_type FROM record_history WHERE record_id = 'c2' ORDER BY id").all() as Array<{ change_type: string }>
    expect(history.map((h) => h.change_type)).toEqual(['archive', 'restore'])
  })

  it('can remove events and world state, which cannot be deleted', () => {
    repo.removeRecord('event', 'e1')
    repo.removeRecord('world_state', 'w1')
    const w = repo.worldMemory()
    expect(w.events).toHaveLength(0)
    expect(w.worldState).toHaveLength(0)
    expect(repo.removedMemory().events[0].title).toBe('The flood')
    expect(() => repo.removeRecord('event', 'e1')).toThrow(/already removed/)
    expect(() => repo.restoreRecord('character', 'c1')).toThrow(/not removed/)
  })
})

describe('keeping the context light at the start of a story', () => {
  const sheet = (name: string) => `Name: ${name}. ${'A long character sheet sentence about them. '.repeat(20)}`
  const fantasy = world({
    characters: [
      rec('character', 'Wren Holloway', { body: sheet('Wren') }),
      rec('character', 'Garrick Holloway', { body: sheet('Garrick') }),
      rec('character', 'Elsie Holloway', { body: sheet('Elsie') }),
      ...Array.from({ length: 30 }, (_, i) => rec('character', `Extra ${i}`, { body: sheet(`Extra ${i}`) }))
    ],
    relationships: [rec('relationship', 'Nell → friends → Liesel Hartwell', { related: ['Nell', 'Liesel Hartwell'] })]
  })

  it('does not fill leftover room with unrelated memories in a big world', () => {
    const picked = pickMemories(fantasy, 'The gates creak open.', 3000, cost)
    expect(picked.other).toEqual([])
    expect(picked.dropped).toBeGreaterThan(0)
  })

  it('a surname inside someone else\'s full name does not bring the whole family', () => {
    const picks = pickMemories(fantasy, 'Wren Holloway waves.', 5000, cost).picks
    const named = picks.filter((p) => p.why === 'named').map((p) => p.title)
    expect(named).toEqual(['Wren Holloway'])
    // Keyword search may still find them related, but then only in short.
    // On its own, the surname still counts.
    expect(pickMemories(fantasy, 'Holloway waves.', 5000, cost).picks.find((p) => p.title === 'Garrick Holloway')?.why).toBe('named')
  })

  it("brings in a relationship only when both sides are here (you always are)", () => {
    const w = world({
      characters: [rec('character', 'Nell'), rec('character', 'Aurel Corvin', { keywords: ['Corvin'] }), ...Array.from({ length: 40 }, (_, i) => rec('character', `Extra ${i}`, { body: 'z'.repeat(300) }))],
      relationships: [
        rec('relationship', 'Nell → friends → Liesel Hartwell', { related: ['Nell', 'Liesel Hartwell'] }),
        rec('relationship', 'Aurel Corvin → teacher → Liesel Hartwell', { related: ['Aurel Corvin', 'Liesel Hartwell'] }),
        rec('relationship', 'Aurel Corvin → rivals → Morvane', { related: ['Aurel Corvin', 'Morvane'] })
      ]
    })
    const why = (title: string) => pickMemories(w, 'Corvin waves.', 3000, cost, new Map(), 'Liesel Hartwell').picks.find((p) => p.title === title)?.why
    expect(why('Aurel Corvin → teacher → Liesel Hartwell')).toBe('connected')
    expect(why('Nell → friends → Liesel Hartwell')).toBeUndefined()
    expect(why('Aurel Corvin → rivals → Morvane')).toBeUndefined()
  })

  it('sends memories nobody named in short, and named ones in full', () => {
    const relevance = new Map([['character:Extra 3', 0.9]])
    const picked = pickMemories(fantasy, 'Wren Holloway waves.', 5000, cost, relevance)
    const extra = picked.relevant.find((l) => l.includes('Extra 3'))!
    const wren = picked.relevant.find((l) => l.includes('Wren'))!
    expect(extra.length).toBeLessThanOrEqual(SHORT_LINE_CHARS)
    expect(wren.length).toBeGreaterThan(500)
  })
})

describe('the narrator prompt', () => {
  it("doesn't pick memories because your persona mentions them", () => {
    const memory = world({ characters: [rec('character', 'Aurel Corvin', { keywords: ['Corvin'], body: 'x'.repeat(400) })] })
    const prompt = buildNarratorPrompt({
      universeName: 'J', universeDescription: '', narrator: { presetId: '', genreIds: [], style: '', premise: '', setting: '', tone: '', rules: '', lore: '', defaultOpening: '', useMemories: true },
      userName: 'Liesel', userPersona: 'Corvin recruited her.', memory: { ...memory, characters: [...memory.characters, ...Array.from({ length: 200 }, (_, i) => rec('character', `Extra ${i}`, { body: 'y'.repeat(400) }))] },
      history: [{ role: 'user', content: 'She walks in.' }], contextTokens: 32768, maxTokens: 3000
    })
    expect(prompt.memoryPicks.map((p) => p.title)).not.toContain('Aurel Corvin')
  })

  it('lists characters with the same expressions on one line', () => {
    const faces = ['neutral', 'happy', 'sad']
    const text = expressionSection([{ name: 'Tobin', labels: faces }, { name: 'Wren', labels: [...faces].reverse() }, { name: 'Gloam', labels: ['smug'] }], 'Liesel')!
    expect(text).toContain('- Tobin, Wren: neutral, happy, sad')
    expect(text).toContain('- Gloam: smug')
  })
})

describe('world facts that name someone', () => {
  const w = world({
    worldState: [
      rec('world_state', 'World: season', { body: 'winter' }),
      rec('world_state', "World: Morvane's fingers", { body: 'Twenty fingers. Tobin has eaten one.' })
    ],
    characters: [
      rec('character', 'Tobin Marsh', { keywords: ['Tobin'] }),
      rec('character', 'Old Morvane', { keywords: ['Morvane'] }),
      rec('character', 'Nell Brightwater', { keywords: ['Nell'] })
    ]
  })

  it('come in only when someone they name is in the scene', () => {
    const quiet = pickMemories(w, 'Nell crosses his arms.', 50000, cost, new Map())
    expect(quiet.relevant.join('\n')).toContain('season')
    expect(quiet.relevant.join('\n')).not.toContain('fingers')
    const tobin = pickMemories(w, 'Tobin grins.', 50000, cost, new Map())
    expect(tobin.relevant.join('\n')).toContain('fingers')
  })
})

describe('a long story', () => {
  it("doesn't bring in everyone the Story so far mentions, only who is in the scene now", () => {
    const people = ['Mira Vance', 'Teodor Hale', 'Rhosyn Ash', 'Ilsa Dorne']
    const memory = world({ characters: people.map((p) => rec('character', p, { body: 'x'.repeat(400) })) })
    const continuity = [
      '## Current scene',
      'The harbour at night.',
      '## Characters present',
      '- Mira Vance: beside Sage, holding the lantern.',
      '## Story so far',
      '- Teodor Hale gave Sage a key. Rhosyn Ash left for the capital. Ilsa Dorne was arrested.'
    ].join('\n')
    const built = buildNarratorPrompt({
      universeName: 'Harbour',
      universeDescription: '',
      narrator: { presetId: '', genreIds: [], style: '', premise: '', setting: '', tone: '', rules: '', lore: '', defaultOpening: '', useMemories: true },
      userName: 'Sage',
      userPersona: '',
      memory,
      history: [{ role: 'user', content: 'I look at the water.' }],
      contextTokens: 32768,
      maxTokens: 500,
      continuity
    })
    const named = built.memoryPicks.filter((p) => p.why === 'named').map((p) => p.title)
    expect(named).toEqual(['Mira Vance'])
    // The summary itself is still sent in full.
    expect(built.messages[0].content).toContain('Ilsa Dorne was arrested')
  })

  it('reads hand-written notes without headings from their newest end', () => {
    expect(sceneNotes('Mira is here.')).toBe('Mira is here.')
    const long = `${'Old history. '.repeat(300)}Now: Mira is here.`
    expect(sceneNotes(long).length).toBe(SCENE_NOTES_CHARS)
    expect(sceneNotes(long).endsWith('Mira is here.')).toBe(true)
    expect(sceneNotes('## Current scene\nDocks.\n## Story so far\n- Long ago.')).toBe('## Current scene\nDocks.')
  })

  it("sends only the newest events shared with someone in the scene, not every event you were in", () => {
    const events = Array.from({ length: 60 }, (_, i) =>
      rec('event', `Event ${i}`, { related: i % 2 ? ['Sage', 'Mira Vance'] : ['Sage'] })
    )
    const memory = world({ characters: [rec('character', 'Mira Vance')], events })
    const picked = pickMemories(memory, 'Mira Vance smiles.', 100_000, cost, new Map(), 'Sage')
    const connected = picked.picks.filter((p) => p.kind === 'event' && p.why === 'connected').map((p) => p.title)
    expect(connected).toEqual(['Event 59', 'Event 57', 'Event 55', 'Event 53', 'Event 51', 'Event 49', 'Event 47', 'Event 45'])
    // Sage's other events are not all sent just because she was there.
    expect(picked.picks.filter((p) => p.kind === 'event' && p.why !== 'other').length).toBeLessThan(20)
  })
})
