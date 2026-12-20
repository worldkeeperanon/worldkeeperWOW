import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { MemoryService } from '../src/main/memory/memoryService'
import { extractJson, parseFacts } from '../src/main/memory/parseFacts'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'
import type { CharacterCardInput, MemoryScanEvent } from '../src/shared/types'

const MIRA: CharacterCardInput = {
  name: 'Mira',
  description: 'A ferry captain.',
  personality: '',
  scenario: '',
  greeting: 'Evening. The ferry to Harrowgate leaves at dusk.',
  exampleDialogue: ''
}

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let memory: MemoryService
let answers: string[]
let requests: CompletionRequest[]
let events: MemoryScanEvent[]

async function fakeAi(req: CompletionRequest): Promise<CompletionResult> {
  requests.push(req)
  const text = answers.shift() ?? '{"facts":[]}'
  req.onText(text)
  return { text, finishReason: 'stop', stopped: false }
}

const db = () => universes.requireOpenDatabase()
const count = (sql: string, ...p: string[]) => Number((db().prepare(sql).get(...p) as { n: number }).n)

/** A chat with: greeting, user message, AI reply. */
function makeChat() {
  const view = chat.repo.createCharacterConversation({ title: 'Ferry', newCharacter: MIRA, userName: 'Sage' })
  const g = view.messages[0].id
  const u = chat.repo.addMessage(view.id, g, 'user', 'Is your brother Tomas still with the Lantern Guild?', null)
  const a = chat.repo.addMessage(
    view.id,
    u,
    'assistant',
    'Mira scowls. "Tomas left the Lantern Guild last winter. Snow has not stopped falling in Harrowgate since."',
    null
  )
  return { id: view.id, g, u, a }
}

const GOOD_ANSWER = JSON.stringify({
  facts: [
    { type: 'character', name: 'Tomas', aliases: [], summary: "Mira's brother.", message: 2, quote: 'your brother Tomas' },
    { type: 'faction', name: 'Lantern Guild', kind: 'guild', summary: '', message: 3, quote: 'Tomas left the Lantern Guild' },
    { type: 'location', name: 'Harrowgate', kind: 'town', inside: '', summary: 'Where the ferry goes.', message: 1, quote: 'ferry to Harrowgate' },
    { type: 'relationship', from: 'Tomas', relation: 'brother of', to: 'Mira', description: '', message: 2, quote: 'your brother Tomas' },
    { type: 'event', title: 'Tomas leaves the Lantern Guild', description: '', when: 'last winter', where: '', participants: ['Tomas', 'Lantern Guild'], message: 3, quote: 'left the Lantern Guild last winter' },
    { type: 'world_state', subject: 'Harrowgate', key: 'weather', value: 'snowing', message: 3, quote: 'Snow has not stopped falling in Harrowgate' },
    { type: 'knowledge', character: 'Sage', belief: 'Tomas is in the Lantern Guild', about: 'Tomas', accurate: false, message: 2, quote: 'still with the Lantern Guild' }
  ]
})

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-memory-'))
  universes = new UniverseManager(join(root, 'Universes'))
  settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  answers = []
  requests = []
  events = []
  chat = new ChatService(universes, settings, async (req) => {
    req.onText('Aye.')
    return { text: 'Aye.', finishReason: 'stop', stopped: false }
  })
  memory = new MemoryService(universes, settings, (e) => events.push(e), fakeAi)
  const u = await universes.create({ name: 'Rivers', description: '' })
  await universes.open(u.id)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('reading the AI answer', () => {
  it('finds JSON wrapped in chatter, code fences and thinking', () => {
    expect(extractJson('Sure!\n```json\n{"facts":[{"a":1},]}\n```')).toEqual({ facts: [{ a: 1 }] })
    expect(extractJson('<think>{"no":1}</think> [1,2]')).toEqual([1, 2])
    expect(extractJson('no json here')).toBeNull()
  })

  it('keeps the complete facts when the answer was cut off', () => {
    const cut = '{"facts":[{"type":"character","name":"A","message":1,"quote":"hello"},{"type":"char'
    expect(extractJson(cut)).toEqual({ facts: [{ type: 'character', name: 'A', message: 1, quote: 'hello' }] })
  })

  it('drops facts without a source or required fields, and fixes the message from the quote', () => {
    const messages = [
      { id: 'm1', role: 'user' as const, content: 'I met “Old Bram” at the mill.' },
      { id: 'm2', role: 'assistant' as const, content: 'The mill burned down years ago.' }
    ]
    const result = parseFacts(
      JSON.stringify({
        facts: [
          { type: 'character', name: 'Old Bram', message: 2, quote: 'met "Old Bram"' }, // quote is in #1
          { type: 'location', name: 'The mill', message: 9, quote: 'not in any message' }, // no source
          { type: 'character', name: '', message: 1, quote: 'mill' }, // no name
          { type: 'dragon', name: 'x', message: 1 }, // unknown type
          { type: 'event', title: 'The mill burned', message: 2, quote: 'something else' } // unverified quote
        ]
      }),
      messages
    )
    expect(result.dropped).toBe(3)
    expect(result.facts).toHaveLength(2)
    expect(result.facts[0].sources[0]).toMatchObject({ messageId: 'm1', verified: true })
    expect(result.facts[1].sources[0]).toMatchObject({ messageId: 'm2', verified: false })
  })

  it('reads other answer shapes models use', () => {
    const messages = [{ id: 'm1', role: 'user' as const, content: 'Tomas sails to Harrowgate.' }]
    const fact = { name: 'Tomas', message: 1, quote: 'Tomas sails' }
    // One list per kind, with thinking text full of brackets before it.
    const perKind = parseFacts(
      'Let me think {about this} [carefully].\n' + JSON.stringify({ characters: [fact], locations: [{ name: 'Harrowgate', message: 1, quote: 'to Harrowgate' }] }),
      messages
    )
    expect(perKind.facts.map((f) => f.kind)).toEqual(['character', 'location'])
    // A different key name, and a single fact on its own.
    expect(parseFacts(JSON.stringify({ memories: [{ type: 'character', ...fact }] }), messages).facts).toHaveLength(1)
    expect(parseFacts(JSON.stringify({ type: 'character', ...fact }), messages).facts).toHaveLength(1)
    // Gemma-style thought channel and a think block.
    expect(parseFacts('<think>{"x":1}</think>[' + JSON.stringify({ type: 'person', ...fact }) + ']', messages).facts).toHaveLength(1)
    // Nothing found is fine, not an error.
    expect(parseFacts('{"facts": []}', messages).error).toBeNull()
  })

  it('accepts quotes shortened with "..."', () => {
    const messages = [{ id: 'm1', role: 'assistant' as const, content: 'Ayame giggles, tilting her head as her black hair shifts. She steps closer.' }]
    const ok = (quote: string) =>
      parseFacts(JSON.stringify({ facts: [{ type: 'character', name: 'Ayame', message: 1, quote }] }), messages).facts[0].sources[0].verified
    expect(ok('Ayame giggles, tilting her head...')).toBe(true)
    expect(ok('Ayame giggles … her black hair shifts. She steps closer…')).toBe(true)
    expect(ok('her black hair … Ayame giggles')).toBe(false) // wrong order
  })

  it('explains an empty answer', () => {
    expect(parseFacts('  ', []).error).toMatch(/empty/)
  })

  it('reports an answer that is not JSON', () => {
    expect(parseFacts('I could not find anything.', []).error).toMatch(/JSON/)
  })
})

describe('scanning a chat', () => {
  it('turns the AI answer into pending suggestions and saves nothing to the world', async () => {
    const c = makeChat()
    answers.push(GOOD_ANSWER)
    const result = await memory.scan(c.id)
    expect(result).toMatchObject({ scannedMessages: 3, proposalsCreated: 7, dropped: 0, remainingMessages: 0 })
    expect(memory.repo.pendingCount()).toBe(7)
    // Only Mira (the character card) is in the world. Nothing else was written.
    expect(count('SELECT COUNT(*) AS n FROM characters')).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM factions')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM source_refs')).toBe(0)
    // The prompt numbered the messages and listed Mira as known.
    const prompt = requests[0].messages[1].content
    expect(prompt).toContain('#3 [Mira]')
    expect(prompt).toContain('- character: Mira')
    expect(events.map((e) => e.state)).toEqual(['running', 'running', 'done'])
  })

  it('only reads new messages on the next scan, with earlier ones as context', async () => {
    const c = makeChat()
    answers.push('{"facts":[]}')
    await memory.scan(c.id)
    expect(memory.status(c.id).unscannedMessages).toBe(0)
    expect((await memory.scan(c.id)).scannedMessages).toBe(0)
    expect(requests).toHaveLength(1)

    chat.repo.addMessage(c.id, c.a, 'user', 'Where is he now?', null)
    expect(memory.status(c.id).unscannedMessages).toBe(1)
    await memory.scan(c.id)
    const prompt = requests[1].messages[1].content
    expect(prompt).toContain('#1 [Sage]: Where is he now?')
    expect(prompt).toContain('EARLIER')
    expect(prompt).not.toContain('#2')
  })

  it('reads a branch from where it splits off when you switch versions', async () => {
    const c = makeChat()
    await memory.scan(c.id)
    // An edited user message makes a new branch after the greeting.
    chat.repo.editMessage(c.id, c.u, 'Is Tomas well?')
    expect(memory.status(c.id).unscannedMessages).toBe(1)
  })

  it('splits a long chat over several scans when it does not fit', async () => {
    await settings.update({ ai: { contextTokens: 1600, maxTokens: 100 } })
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: { ...MIRA, greeting: '' }, userName: 'Sage' })
    let parent: string | null = null
    for (let i = 0; i < 12; i++) parent = chat.repo.addMessage(view.id, parent, 'user', `Line ${i} `.repeat(40), null)
    const first = await memory.scan(view.id)
    expect(first.scannedMessages).toBeGreaterThan(0)
    expect(first.remainingMessages).toBe(12 - first.scannedMessages)
    expect(memory.status(view.id).unscannedMessages).toBe(first.remainingMessages)
  })

  it('fails clearly, and saves nothing, when the answer is not JSON', async () => {
    const c = makeChat()
    answers.push('Here are some facts: Tomas is a brother.')
    await expect(memory.scan(c.id)).rejects.toThrow(/JSON.*began: "Here are some facts/)
    expect(memory.repo.pendingCount()).toBe(0)
    expect(memory.status(c.id).unscannedMessages).toBe(3) // try again later
  })

  it('never saves a scan into a universe that was switched meanwhile', async () => {
    const c = makeChat()
    const other = await universes.create({ name: 'Other', description: '' })
    memory = new MemoryService(universes, settings, () => {}, async () => {
      await universes.open(other.id) // the user switches universe while the AI reads
      return { text: GOOD_ANSWER, finishReason: 'stop', stopped: false }
    })
    await expect(memory.scan(c.id)).rejects.toThrow(/closed/)
    expect(memory.repo.pendingCount()).toBe(0) // the other universe got nothing
  })

  it('starts an automatic scan after enough new messages when switched on', async () => {
    const c = makeChat()
    memory.maybeAutoScan(c.id)
    expect(requests).toHaveLength(0) // off by default
    await settings.update({ memory: { autoScan: true, autoScanEvery: 3 } })
    memory.maybeAutoScan(c.id)
    await new Promise((r) => setTimeout(r, 10))
    expect(requests).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ state: 'done', automatic: true })
    memory.maybeAutoScan(c.id) // nothing new since
    expect(requests).toHaveLength(1)
  })
})

describe('approving suggestions', () => {
  async function scanned() {
    const c = makeChat()
    answers.push(GOOD_ANSWER)
    await memory.scan(c.id)
    const byKind = Object.fromEntries(memory.repo.listProposals().map((p) => [p.kind, p]))
    return { c, byKind }
  }

  it('lists new places and people first, and warns about names not in the world yet', async () => {
    const { byKind } = await scanned()
    expect(memory.repo.listProposals().map((p) => p.kind).slice(0, 3)).toEqual(['character', 'location', 'faction'])
    expect(byKind.relationship.warnings.join(' ')).toMatch(/"Tomas" is not in this world yet/)
    expect(byKind.relationship.sources[0]).toMatchObject({ verified: true, messageExists: true })
  })

  it('saves each kind with its source and history, only when approved', async () => {
    const { c, byKind } = await scanned()
    // A relationship needs both people saved first.
    expect(() => memory.repo.approve(byKind.relationship.id)).toThrow(/Tomas/)
    expect(byKind.relationship.id && memory.repo.getProposal(byKind.relationship.id).status).toBe('pending')

    memory.repo.approve(byKind.character.id)
    memory.repo.approve(byKind.faction.id)
    memory.repo.approve(byKind.location.id)
    memory.repo.approve(byKind.relationship.id)
    memory.repo.approve(byKind.event.id)
    memory.repo.approve(byKind.world_state.id)
    // Sage is not a saved character, so knowledge needs a character first.
    expect(() => memory.repo.approve(byKind.knowledge.id)).toThrow(/Sage/)
    memory.repo.approve(byKind.knowledge.id, { ...byKind.knowledge.fields, character: 'Mira', belief: 'Tomas left the guild' })

    expect(memory.repo.pendingCount()).toBe(0)
    const world = memory.repo.worldMemory()
    expect(world.characters.map((r) => r.title)).toEqual(['Mira', 'Tomas'])
    expect(world.relationships[0].title).toBe('Tomas → brother of → Mira')
    expect(world.events[0].subtitle).toContain('with Tomas, Lantern Guild')
    expect(world.worldState[0]).toMatchObject({ title: 'Harrowgate: weather', body: 'snowing' })
    expect(world.knowledge[0]).toMatchObject({ title: 'Mira knows', body: 'Tomas left the guild' })
    // Every record has a source pointing at a real message of this chat, with the quote.
    for (const list of Object.values(world))
      for (const r of list) if (r.title !== 'Mira') expect(r.sources[0]?.conversationId).toBe(c.id)
    expect(world.characters[1].sources[0].excerpt).toBe('your brother Tomas')
    expect(count("SELECT COUNT(*) AS n FROM record_history WHERE changed_by = 'ai-approved'")).toBe(7)
  })

  it('keeps the AI original when you edit before approving', async () => {
    const { byKind } = await scanned()
    const p = memory.repo.approve(byKind.character.id, { ...byKind.character.fields, summary: 'Older brother of Mira.' })
    expect(p.edited).toBe(true)
    expect(p.originalFields.summary).toBe("Mira's brother.")
    expect(p.fields.summary).toBe('Older brother of Mira.')
    const row = db().prepare('SELECT payload FROM memory_proposals WHERE id = ?').get(p.id) as { payload: string }
    expect(JSON.parse(row.payload).summary).toBe("Mira's brother.")
  })

  it('adds new information to an existing character instead of making a duplicate', async () => {
    const c = makeChat()
    answers.push(
      JSON.stringify({ facts: [{ type: 'character', name: 'mira', aliases: ['Captain'], summary: 'Has a brother called Tomas.', message: 2, quote: 'your brother Tomas' }] })
    )
    await memory.scan(c.id)
    const [p] = memory.repo.listProposals()
    expect(p).toMatchObject({ action: 'update', targetName: 'Mira' })
    memory.repo.approve(p.id)
    const world = memory.repo.worldMemory()
    expect(world.characters).toHaveLength(1)
    expect(world.characters[0].body).toBe('A ferry captain.') // the card text is untouched
    expect(world.characters[0].notes).toEqual(['Has a brother called Tomas.'])
    expect(world.characters[0].subtitle).toContain('also Captain')
    // The chat's character card still works.
    expect(chat.repo.getCharacter(world.characters[0].id)?.description).toBe('A ferry captain.')
  })

  it('keeps the old value when world state changes', async () => {
    const c = makeChat()
    const state = (value: string) =>
      JSON.stringify({ facts: [{ type: 'world_state', subject: 'world', key: 'season', value, message: 3, quote: 'last winter' }] })
    answers.push(state('winter'))
    await memory.scan(c.id)
    memory.repo.approve(memory.repo.listProposals()[0].id)
    chat.repo.addMessage(c.id, c.a, 'user', 'Spring came at last winter end.', null)
    answers.push(state('spring'))
    await memory.scan(c.id)
    const p = memory.repo.listProposals()[0]
    expect(p.warnings.join(' ')).toContain('Currently "winter"')
    memory.repo.approve(p.id)
    const ws = memory.repo.worldMemory().worldState
    expect(ws).toHaveLength(1)
    expect(ws[0].body).toBe('spring')
    expect(ws[0].history?.map((h) => h.value)).toEqual(['winter'])
  })

  it('rejects, and a reviewed decision cannot be changed', async () => {
    const { byKind } = await scanned()
    memory.repo.reject(byKind.event.id, 'Not canon')
    expect(memory.repo.listProposals(true)[0]).toMatchObject({ status: 'rejected', reviewNote: 'Not canon' })
    expect(() => memory.repo.approve(byKind.event.id)).toThrow(/already reviewed/)
    expect(() =>
      db().prepare("UPDATE memory_proposals SET status = 'approved' WHERE id = ?").run(byKind.event.id)
    ).toThrow(/already reviewed/)
    expect(() => db().prepare("UPDATE memory_proposals SET payload = '{}' WHERE id = ?").run(byKind.character.id)).toThrow(
      /original/
    )
  })
})

describe('deleting messages that memories came from', () => {
  it('withdraws pending suggestions but refuses to delete the source of an approved memory', async () => {
    const c = makeChat()
    answers.push(GOOD_ANSWER)
    await memory.scan(c.id)
    const character = memory.repo.listProposals().find((p) => p.kind === 'character')!
    memory.repo.approve(character.id) // sourced on message 2 (the user message)
    // Message 2 and everything after it: refused, an approved memory uses it.
    expect(() => chat.repo.deleteMessage(c.id, c.u)).toThrow(/source/)
    // Message 3 only has pending suggestions: allowed, and they are withdrawn.
    chat.repo.deleteMessage(c.id, c.a)
    const withdrawn = memory.repo.listProposals(true).filter((p) => p.status === 'superseded')
    expect(withdrawn.length).toBeGreaterThan(0)
    expect(withdrawn[0].reviewNote).toMatch(/deleted/)
    expect(memory.repo.listProposals().every((p) => p.sources.every((s) => s.messageExists))).toBe(true)
  })

  it('lets a chat with only unapproved suggestions be deleted forever', async () => {
    const c = makeChat()
    answers.push(GOOD_ANSWER)
    await memory.scan(c.id)
    memory.repo.reject(memory.repo.listProposals()[0].id)
    chat.repo.deleteConversation(c.id)
    chat.repo.purgeConversation(c.id)
    expect(memory.repo.pendingCount()).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM memory_proposals')).toBe(7) // the review history stays
  })
})

describe('isolation', () => {
  it('shows suggestions only in the universe they came from', async () => {
    const c = makeChat()
    answers.push(GOOD_ANSWER)
    await memory.scan(c.id)
    const other = await universes.create({ name: 'Other', description: '' })
    await universes.open(other.id)
    expect(memory.repo.pendingCount()).toBe(0)
    expect(memory.repo.worldMemory().characters).toHaveLength(0)
  })
})

describe('deleting a chat forever after its memories were deleted forever', () => {
  it('is allowed once no saved memory uses the chat any more', async () => {
    const c = makeChat()
    answers.push(JSON.stringify({ facts: [{ type: 'location', name: 'Harrowgate', kind: 'town', inside: '', summary: 'Where the ferry goes.', message: 1, quote: 'ferry to Harrowgate' }] }))
    await memory.scan(c.id)
    const p = memory.repo.listProposals().find((x) => x.kind === 'location')!
    memory.repo.approve(p.id)
    const id = (db().prepare("SELECT id FROM locations WHERE name = 'Harrowgate'").get() as { id: string }).id
    chat.repo.deleteConversation(c.id)
    // While the place exists, the chat is its source and must stay.
    expect(() => chat.repo.purgeConversation(c.id)).toThrow(/source/)
    memory.repo.removeRecord('location', id)
    expect(memory.repo.deleteForever([{ kind: 'location', id }]).done).toBe(1)
    expect(() => chat.repo.purgeConversation(c.id)).not.toThrow()
  })
})
