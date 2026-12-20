import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { MemoryRepository } from '../src/main/memory/memoryRepository'
import { ImportService } from '../src/main/import/importService'
import { guessKind, parseImportFile } from '../src/main/import/cardParser'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'

const CARD_V2 = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: 'Thornfield RPG',
    description: '{{char}} narrates a world where spirit energy is real.',
    personality: 'Playful, dramatic.',
    scenario: '{{user}} is a new teacher at the academy.',
    first_mes: 'The academy gates loom ahead of {{user}}.',
    mes_example: '',
    system_prompt: '',
    character_book: {
      entries: [
        { keys: ['Corvin', 'Aurel'], content: 'Age: 28\nAppearance: white hair, blindfold\nPersonality: cocky', comment: 'Aurel Corvin', enabled: true },
        { keys: ['spirit energy'], content: 'Energy born of negative emotion.', comment: 'Spirit Energy', enabled: true },
        { keys: ['Tokyo Thornfield High'], content: 'A hidden school.', name: 'Tokyo Thornfield High School', enabled: false },
        { keys: ['empty'], content: '   ' }
      ]
    }
  }
}

const WORLD_INFO = {
  entries: {
    '0': { uid: 0, key: ['Ashdown'], keysecondary: [], comment: 'Ashdown Clan', content: 'An old sorcerer family.', disable: false },
    '1': { uid: 1, key: ['Lanternside'], comment: '', content: 'A busy district.', disable: true }
  }
}

/** A tiny PNG (no real picture data needed) with a text chunk holding the card. */
function pngWith(keyword: string, text: string): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)])
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.alloc(13)),
    chunk('tEXt', Buffer.concat([Buffer.from(keyword + '\0', 'latin1'), Buffer.from(text, 'latin1')])),
    chunk('IEND', Buffer.alloc(0))
  ])
}

describe('card and lorebook reader', () => {
  it('reads a version 2 card from a PNG, with its lorebook', () => {
    const png = pngWith('chara', Buffer.from(JSON.stringify(CARD_V2)).toString('base64'))
    const parsed = parseImportFile('rpg.png', png)
    expect(parsed.format).toBe('character card')
    expect(parsed.card?.name).toBe('Thornfield RPG')
    expect(parsed.card?.description).toBe('{{char}} narrates a world where spirit energy is real.')
    expect(parsed.card?.scenario).toBe('{{user}} is a new teacher at the academy.') // {{user}} is filled in later
    expect(parsed.entries.map((e) => [e.title, e.suggestedKind, e.enabled])).toEqual([
      ['Aurel Corvin', 'character', true],
      ['Spirit Energy', 'lore', true],
      ['Tokyo Thornfield High School', 'location', false]
    ])
  })

  it('prefers a version 3 chunk, and reads plain JSON cards and old flat cards', () => {
    const v3 = { ...CARD_V2, spec: 'chara_card_v3', data: { ...CARD_V2.data, name: 'Version Three' } }
    const png = Buffer.concat([
      pngWith('chara', Buffer.from(JSON.stringify(CARD_V2)).toString('base64')).subarray(0, -12),
      pngWith('ccv3', Buffer.from(JSON.stringify(v3)).toString('base64')).subarray(8)
    ])
    expect(parseImportFile('x.png', png).card?.name).toBe('Version Three')
    expect(parseImportFile('x.json', Buffer.from(JSON.stringify(CARD_V2))).card?.name).toBe('Thornfield RPG')
    const flat = parseImportFile('old.json', Buffer.from(JSON.stringify({ char_name: 'Mira', char_persona: 'A captain.', char_greeting: 'Hi.' })))
    expect(flat.card).toMatchObject({ name: 'Mira', description: 'A captain.', firstMessage: 'Hi.' })
  })

  it('reads a world info lorebook', () => {
    const parsed = parseImportFile('world.json', Buffer.from(JSON.stringify(WORLD_INFO)))
    expect(parsed.format).toBe('lorebook')
    expect(parsed.entries.map((e) => [e.title, e.keys, e.enabled, e.suggestedKind])).toEqual([
      ['Ashdown Clan', ['Ashdown'], true, 'faction'],
      ['Lanternside', ['Lanternside'], false, 'lore']
    ])
  })

  it('explains files it cannot read', () => {
    expect(() => parseImportFile('a.json', Buffer.from('not json'))).toThrow(/not valid JSON/)
    expect(() => parseImportFile('a.png', pngWith('other', 'x'))).toThrow(/without a character card/)
    expect(() => parseImportFile('a.json', Buffer.from('{"hello":1}'))).toThrow(/knows how to read/)
    expect(guessKind('The Old Library', 'Dusty shelves.')).toBe('lore')
  })
})

describe('importing into a universe', () => {
  let root: string
  let universes: UniverseManager
  let imports: ImportService
  let memory: MemoryRepository
  let lastRequest: CompletionRequest | null

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'worldkeeper-import-'))
    universes = new UniverseManager(join(root, 'Universes'))
    imports = new ImportService(universes)
    memory = new MemoryRepository(() => universes.requireOpenDatabase())
    const u = await universes.create({ name: 'Thornfield', description: '' })
    await universes.open(u.id)
  })
  afterEach(() => {
    universes.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('turns chosen entries into suggestions that only join the world when approved, with the file as source', () => {
    const preview = imports.previewBytes('rpg.json', Buffer.from(JSON.stringify(CARD_V2)))
    expect(preview.suggestedCardUse).toBe('world')
    const result = imports.confirm({
      token: preview.token,
      cardUse: 'world',
      entries: [
        { index: 0, kind: 'character' },
        { index: 1, kind: 'lore' },
        { index: 2, kind: 'skip' }
      ]
    })
    expect(result.suggestions).toBe(2)
    const db = universes.requireOpenDatabase()
    expect((db.prepare('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n).toBe(0)

    const pending = memory.listProposals()
    expect(pending.map((p) => [p.kind, p.importName])).toEqual([
      ['character', 'rpg.json'],
      ['lore', 'rpg.json']
    ])
    expect(pending[0].fields).toMatchObject({ name: 'Aurel Corvin', aliases: 'Corvin, Aurel' })
    expect(pending[1].fields).toMatchObject({ title: 'Spirit Energy', keywords: 'spirit energy' })

    for (const p of pending) memory.approve(p.id)
    const world = memory.worldMemory()
    expect(world.characters[0].title).toBe('Aurel Corvin')
    expect(world.lore[0]).toMatchObject({ title: 'Spirit Energy', keywords: ['spirit energy'] })
    expect(world.lore[0].sources[0]).toMatchObject({ importName: 'rpg.json', messageId: null })
    // The file itself is kept, and cannot be changed.
    expect(() => db.prepare("UPDATE imports SET file_name = 'x'").run()).toThrow(/kept as they were read/)
  })

  it('keeps the kinds and fields a Worldkeeper-tagged lorebook gives each entry', () => {
    const tag = (kind: string, fields?: Record<string, string>) => ({ extensions: { worldkeeper: { kind, fields } } })
    const book = {
      name: 'Tagged',
      entries: {
        '0': { key: ['Tobin Marsh', 'Tobin'], comment: 'Tobin Marsh', content: 'A strong student.', ...tag('character') },
        '1': { key: ['Wren Holloway', 'Wren'], comment: 'Wren Holloway', content: 'A shikigami user.', ...tag('character') },
        '2': { key: ['Tokyo Thornfield High'], comment: 'Tokyo Thornfield High', content: 'A hidden school.', ...tag('location', { type: 'school' }) },
        '3': { key: ['Ashdown Clan'], comment: 'Ashdown Clan', content: 'An old family.', ...tag('faction', { type: 'clan' }) },
        '4': { key: ['Spirit Energy'], comment: 'Spirit Energy', content: 'Energy from negative emotion.', ...tag('lore', { category: 'magic' }) },
        '5': { key: ['Tobin', 'Wren'], comment: 'Tobin and Wren', content: 'Classmates.', ...tag('relationship', { from: 'Tobin', to: 'Wren', relation: 'classmates' }) },
        '6': { key: ['finger'], comment: 'Tobin eats the finger', content: 'He swallows it.', ...tag('event', { when: 'June 2018', where: 'Tokyo Thornfield High', participants: 'Tobin Marsh' }) },
        '7': { key: ['Morvane'], comment: 'Fingers found', content: '1 of 20', ...tag('world_state', { subject: 'world', key: 'Fingers found', value: '1 of 20' }) },
        '8': { key: ['secret'], comment: 'Wren knows', content: 'Tobin is a vessel.', ...tag('knowledge', { character: 'Wren', about: 'Tobin', belief: 'Tobin is a vessel.', accurate: 'yes' }) },
        '9': { key: ['broken'], comment: 'Half a relationship', content: 'No sides given.', ...tag('relationship') },
        '10': { key: ['odd'], comment: 'Unknown kind', content: 'Just text.', ...tag('spaceship') }
      }
    }
    const preview = imports.previewBytes('tagged.json', Buffer.from(JSON.stringify(book)))
    expect(preview.entries.map((e) => e.suggestedKind)).toEqual([
      'character', 'character', 'location', 'faction', 'lore', 'relationship', 'event', 'world_state', 'knowledge', 'relationship', 'lore'
    ])
    expect(preview.entries[5]).not.toHaveProperty('fields')
    imports.confirm({ token: preview.token, cardUse: 'skip', entries: preview.entries.map((e) => ({ index: e.index, kind: e.suggestedKind })) })
    const pending = memory.listProposals()
    // The relationship with no sides becomes lore instead of failing.
    expect(pending.filter((p) => p.kind === 'lore')).toHaveLength(3)

    const result = memory.approveMany(pending.map((p) => p.id))
    expect(result).toMatchObject({ done: 11, failed: 0 })
    const world = memory.worldMemory()
    expect(world.characters).toHaveLength(2)
    expect(world.locations).toHaveLength(1)
    expect(world.factions).toHaveLength(1)
    expect(world.relationships).toHaveLength(1)
    expect(world.events).toHaveLength(1)
    expect(world.worldState).toHaveLength(1)
    expect(world.knowledge).toHaveLength(1)
    expect(world.lore).toHaveLength(3)
  })

  it('suggests the card itself as a character when you say so, and adds to existing lore', () => {
    const p1 = imports.previewBytes('rpg.json', Buffer.from(JSON.stringify(CARD_V2)))
    imports.confirm({ token: p1.token, cardUse: 'character', entries: [{ index: 1, kind: 'lore' }] })
    for (const p of memory.listProposals()) memory.approve(p.id)
    expect(memory.worldMemory().characters[0]).toMatchObject({ title: 'Thornfield RPG' })
    expect(memory.worldMemory().characters[0].body).toContain('Thornfield RPG narrates a world')

    const again = { ...CARD_V2, data: { ...CARD_V2.data, character_book: { entries: [{ keys: ['CE'], content: 'It can be refined.', comment: 'Spirit energy' }] } } }
    const p2 = imports.previewBytes('rpg2.json', Buffer.from(JSON.stringify(again)))
    imports.confirm({ token: p2.token, cardUse: 'skip', entries: [{ index: 0, kind: 'lore' }] })
    const pending = memory.listProposals()
    expect(pending[0]).toMatchObject({ action: 'update', targetName: 'Spirit Energy' })
    memory.approve(pending[0].id)
    const lore = memory.worldMemory().lore
    expect(lore).toHaveLength(1)
    expect(lore[0].body).toBe('Energy born of negative emotion.\n\nIt can be refined.')
    expect(lore[0].keywords).toEqual(['spirit energy', 'CE'])
  })

  it('updates an earlier import in place: same records and pictures, new text, old facts moved to Removed', () => {
    const tag = (kind: string, fields?: Record<string, string>) => ({ extensions: { worldkeeper: { kind, fields } } })
    const v1 = {
      name: 'fantasy',
      entries: {
        '0': { key: ['Aurel Corvin', 'Corvin', 'Six Eyes kid'], comment: 'Aurel Corvin', content: 'The strongest. Dies in Shinjuku.', ...tag('character') },
        '1': { key: ['Silas Varek'], comment: 'Silas Varek', content: 'Curse user.', ...tag('character') },
        '2': { key: ['Shinjuku'], comment: 'Shinjuku', content: 'Where Corvin died.', ...tag('location', { type: 'ward' }) },
        '3': { key: ['Corvin', 'Varek'], comment: 'Corvin and Varek', content: 'Corvin killed him.', ...tag('relationship', { from: 'Aurel Corvin', to: 'Silas Varek', relation: 'killer' }) },
        '4': { key: ['death'], comment: "Corvin's death", content: 'Morvane kills Corvin.', ...tag('event', { when: '2018' }) },
        '5': { key: ['Shinjuku Showdown'], comment: 'Shinjuku Showdown', content: 'Corvin dies.', ...tag('lore') }
      }
    }
    const v2 = {
      name: 'fantasy',
      entries: {
        '0': { key: ['Aurel Corvin', 'Corvin'], comment: 'Aurel Corvin', content: 'The strongest. Alive here.', ...tag('character') },
        '1': { key: ['Silas Varek'], comment: 'Silas Varek', content: 'Curse user, alive.', ...tag('character') },
        '5': { key: ['Six Eyes kid'], comment: 'Six Eyes kid', content: 'Corvin as a boy.', ...tag('character') },
        '2': { key: ['Shinjuku'], comment: 'Shinjuku', content: 'A busy ward.', ...tag('location', { type: 'ward' }) },
        '3': { key: ['Corvin', 'Varek'], comment: 'Corvin and Varek', content: 'Former best friends.', ...tag('relationship', { from: 'Aurel Corvin', to: 'Silas Varek', relation: 'former friends' }) },
        '4': { key: ['Shinjuku Showdown'], comment: 'Shinjuku Showdown', content: 'Canon reference: Corvin dies.', ...tag('lore') }
      }
    }
    const all = (p: { entries: Array<{ index: number; suggestedKind: string }> }) =>
      p.entries.map((e) => ({ index: e.index, kind: e.suggestedKind as never }))

    const first = imports.previewBytes('Thornfield Kaisen (full lorebook).json', Buffer.from(JSON.stringify(v1)))
    expect(first.earlierImports).toEqual([])
    imports.confirm({ token: first.token, cardUse: 'skip', entries: all(first) })
    memory.approveMany(memory.listProposals().map((p) => p.id))
    // Something you added from a chat-free world editor stays too: a lore entry with no import source.
    const db = universes.requireOpenDatabase()
    const corvin = memory.worldMemory().characters.find((c) => c.title === 'Aurel Corvin')!
    // Corvin has a portrait.
    db.prepare("INSERT INTO images (id, character_id, kind, file, file_name, bytes) VALUES ('img1', ?, 'gallery', 'img1.png', 'g.png', 1)").run(corvin.id)
    db.prepare("UPDATE characters SET portrait_image_id = 'img1' WHERE id = ?").run(corvin.id)

    const second = imports.previewBytes('Thornfield Kaisen full lorebook.json', Buffer.from(JSON.stringify(v2)))
    expect(second.earlierImports).toHaveLength(1)
    expect(second.earlierImports[0]).toMatchObject({ fileName: 'Thornfield Kaisen (full lorebook).json', records: 6 })
    const result = imports.confirm({ token: second.token, cardUse: 'skip', entries: all(second), replacesImportId: second.earlierImports[0].id })
    // The old relationship, event and lore are in Removed; characters and the place are not.
    expect(result).toEqual({ suggestions: 6, removed: 3 })
    const removed = memory.removedMemory()
    expect([...removed.relationships, ...removed.events, ...removed.lore]).toHaveLength(3)
    expect([...removed.characters, ...removed.locations]).toHaveLength(0)

    const pending = memory.listProposals()
    const corvinSuggestion = pending.find((p) => p.fields.name === 'Aurel Corvin')!
    expect(corvinSuggestion).toMatchObject({ action: 'update', replaces: true, targetName: 'Aurel Corvin' })
    expect(corvinSuggestion.fields).not.toHaveProperty('__replace')
    const approved = memory.approveMany(pending.map((p) => p.id))
    expect(approved).toMatchObject({ done: 6, failed: 0 })

    const world = memory.worldMemory()
    expect(world.characters).toHaveLength(2)
    const after = world.characters.find((c) => c.title === 'Aurel Corvin')!
    expect(after.id).toBe(corvin.id)
    expect(after.body).toBe('The strongest. Alive here.')
    // An entry that matches Corvin only by another name adds a note instead of replacing his text.
    expect(after.notes).toEqual(['Corvin as a boy.'])
    expect((db.prepare('SELECT portrait_image_id AS p FROM characters WHERE id = ?').get(corvin.id) as { p: string }).p).toBe('img1')
    expect(world.locations.map((l) => l.body)).toEqual(['A busy ward.'])
    expect(world.relationships).toHaveLength(1)
    expect(world.events).toHaveLength(0)
    expect(world.lore.map((l) => l.body)).toEqual(['Canon reference: Corvin dies.'])
    // The old text is kept in the character's history.
    const history = db.prepare("SELECT before_json FROM record_history WHERE record_table = 'characters' AND record_id = ? AND change_type = 'update'").all(corvin.id) as Array<{ before_json: string }>
    expect(history.some((h) => h.before_json.includes('Dies in Shinjuku'))).toBe(true)
    // Only the newest file's note is shown, not one per import.
    const varek = world.characters.find((c) => c.title === 'Silas Varek')!
    expect(varek.sources.map((s) => s.importName)).toEqual(['Thornfield Kaisen full lorebook.json'])
    expect(after.sources.every((s) => s.importName === 'Thornfield Kaisen full lorebook.json')).toBe(true)
    // An old file that no longer has notes on anything stops showing as an earlier import.
    const third = imports.previewBytes('Thornfield Kaisen (inc ocs).json', Buffer.from(JSON.stringify(v2)))
    expect(third.earlierImports.map((i) => i.fileName)).toEqual(['Thornfield Kaisen full lorebook.json'])
  })

  it('keeps chat sources when a lorebook update replaces the lorebook note', () => {
    const preview = imports.previewBytes('a.json', Buffer.from(JSON.stringify(WORLD_INFO)))
    imports.confirm({ token: preview.token, cardUse: 'skip', entries: [{ index: 0, kind: 'lore' }] })
    memory.approveMany(memory.listProposals().map((p) => p.id))
    const db = universes.requireOpenDatabase()
    const lore = memory.worldMemory().lore[0]
    db.prepare("INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt) VALUES ('chat1', 'lore_entries', ?, 'user', NULL, 'You said so')").run(lore.id)
    const again = imports.previewBytes('a (2).json', Buffer.from(JSON.stringify(WORLD_INFO)))
    imports.confirm({ token: again.token, cardUse: 'skip', entries: [{ index: 0, kind: 'lore' }], replacesImportId: again.earlierImports[0].id })
    memory.approveMany(memory.listProposals().map((p) => p.id))
    const sources = memory.worldMemory().lore[0].sources
    expect(sources).toHaveLength(2)
    expect(sources.filter((s) => s.importName).map((s) => s.importName)).toEqual(['a (2).json'])
    expect(sources.some((s) => s.byYou)).toBe(true)
  })

  it('still adds to existing records when the import is not marked as a new version', () => {
    const preview = imports.previewBytes('a.json', Buffer.from(JSON.stringify(WORLD_INFO)))
    imports.confirm({ token: preview.token, cardUse: 'skip', entries: [{ index: 0, kind: 'lore' }] })
    memory.approveMany(memory.listProposals().map((p) => p.id))
    const again = imports.previewBytes('a.json', Buffer.from(JSON.stringify({ entries: { '0': { key: ['Ashdown'], comment: 'Ashdown Clan', content: 'More text.' } } })))
    expect(again.earlierImports).toHaveLength(1)
    expect(imports.confirm({ token: again.token, cardUse: 'skip', entries: [{ index: 0, kind: 'lore' }] })).toEqual({ suggestions: 1 })
    const p = memory.listProposals()[0]
    expect(p).toMatchObject({ action: 'update', replaces: false })
    memory.approve(p.id)
    expect(memory.worldMemory().lore[0].body).toBe('An old sorcerer family.\n\nMore text.')
  })

  it('refuses to save a preview into a different universe', async () => {
    const preview = imports.previewBytes('rpg.json', Buffer.from(JSON.stringify(CARD_V2)))
    universes.close()
    const other = await universes.create({ name: 'Other', description: '' })
    await universes.open(other.id)
    expect(() => imports.confirm({ token: preview.token, cardUse: 'skip', entries: [{ index: 1, kind: 'lore' }] })).toThrow(
      /universe changed/
    )
  })

  it('gives the narrator lore, putting lore the chat mentions first', async () => {
    const preview = imports.previewBytes('world.json', Buffer.from(JSON.stringify(WORLD_INFO)))
    imports.confirm({ token: preview.token, cardUse: 'skip', entries: [{ index: 0, kind: 'lore' }, { index: 1, kind: 'lore' }] })
    for (const p of memory.listProposals()) memory.approve(p.id)

    const settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
    const chat = new ChatService(universes, settings, async (req): Promise<CompletionResult> => {
      lastRequest = req
      return { text: '(Narrator)\nOk.', finishReason: 'stop', stopped: false }
    })
    const view = chat.repo.createConversation({ title: '', userName: 'Ayame', userPersona: '', openingScene: '' })
    const msg = chat.repo.addMessage(view.id, null, 'user', 'We head to lanternside tonight.', null)
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: msg }, () => {})
    const system = lastRequest!.messages[0].content
    expect(system.indexOf('[Lore] Lanternside')).toBeGreaterThan(-1)
    expect(system.indexOf('[Lore] Lanternside')).toBeLessThan(system.indexOf('[Lore] Ashdown Clan'))
  })
})

describe('merged lorebook entries', () => {
  it('do not stack up again on every update', async () => {
    const { addNote, uniqueNotes } = await import('../src/main/memory/memoryRepository')
    const note = 'Name: Percival Ravensworth (the ancestor) Role: Meiji-era sorcerer.'
    expect(addNote([note], note, 'Hollowmind.', true)).toEqual([note])
    expect(addNote([note], 'Name: Percival Ravensworth (the ancestor) Role: Meiji-era sorcerer, rewritten.', 'Hollowmind.', true)).toEqual([
      'Name: Percival Ravensworth (the ancestor) Role: Meiji-era sorcerer, rewritten.'
    ])
    expect(addNote(['Old note.'], 'New note.', 'Hollowmind.', false)).toEqual(['Old note.', 'New note.'])
    expect(uniqueNotes([note, note, ` ${note} `, 'Hollowmind.'], 'Hollowmind.')).toEqual([note])
  })
})
