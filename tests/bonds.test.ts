import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { MemoryService } from '../src/main/memory/memoryService'
import { parseFacts } from '../src/main/memory/parseFacts'
import { BondRepository } from '../src/main/bonds/bondRepository'
import { bondsSection, buildNarratorPrompt } from '../src/main/chat/promptBuilder'
import { describeScore, parseChange } from '../src/shared/bonds'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'
import type { NarratorProfile } from '../src/shared/types'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let memory: MemoryService
let bonds: BondRepository
let answers: string[]
let requests: CompletionRequest[]

const db = () => universes.requireOpenDatabase()
const count = (sql: string, ...p: string[]) => Number((db().prepare(sql).get(...p) as { n: number }).n)

async function fakeAi(req: CompletionRequest): Promise<CompletionResult> {
  requests.push(req)
  const text = answers.shift() ?? '{"facts":[]}'
  req.onText(text)
  return { text, finishReason: 'stop', stopped: false }
}

/** A narrator chat where Sage helps Mira, and Mira is a saved character. */
function makeChat(title = 'Docks') {
  const view = chat.repo.createConversation({ title, userName: 'Sage', userPersona: '', openingScene: '(Narrator)\nThe docks are quiet.' })
  const first = view.messages[0].id
  const u = chat.repo.addMessage(view.id, first, 'user', 'I pull Mira out of the water before the current takes her.', null)
  const a = chat.repo.addMessage(view.id, u, 'assistant', '(Mira)\n(She coughs, clutching your arm)\n"You... you came back for me."', null)
  return { id: view.id, u, a }
}

const BOND_ANSWER = JSON.stringify({
  facts: [
    { type: 'bond', character: 'Mira', trust: '+2', affection: 1, respect: '0', feeling: 'grateful but shaken', why: 'Sage saved her life.', message: 2, quote: 'you came back for me' }
  ]
})

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-bonds-'))
  universes = new UniverseManager(join(root, 'Universes'))
  settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  answers = []
  requests = []
  chat = new ChatService(universes, settings, async (req) => {
    req.onText('(Narrator)\nThe tide turns.')
    return { text: '(Narrator)\nThe tide turns.', finishReason: 'stop', stopped: false }
  })
  memory = new MemoryService(universes, settings, () => {}, fakeAi)
  bonds = new BondRepository(db)
  const u = await universes.create({ name: 'Harbour', description: '' })
  await universes.open(u.id)
  db().prepare("INSERT INTO characters (id, name, aliases, summary) VALUES ('mira', 'Mira', '[]', 'A ferry captain.')").run()
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('reading changes', () => {
  it('reads +2, -1, real minus signs and numbers, within ±5', () => {
    expect(parseChange('+2')).toBe(2)
    expect(parseChange('−3')).toBe(-3)
    expect(parseChange(1)).toBe(1)
    expect(parseChange('+9 (huge)')).toBe(5)
    expect(parseChange('')).toBe(0)
    expect(parseChange('a lot')).toBe(0)
  })

  it('puts scores into words', () => {
    expect(describeScore('trust', -9)).toBe('deeply distrusts')
    expect(describeScore('affection', 0)).toBe('feels neutral about')
    expect(describeScore('respect', 6)).toBe('greatly respects')
  })

  it('takes bond facts from the AI answer, and drops empty ones', () => {
    const msgs = [
      { id: 'm1', role: 'user' as const, content: 'I pull Mira out.' },
      { id: 'm2', role: 'assistant' as const, content: '"You came back for me."' }
    ]
    const r = parseFacts(BOND_ANSWER, msgs)
    expect(r.facts).toHaveLength(1)
    expect(r.facts[0].kind).toBe('bond')
    expect(r.facts[0].fields).toMatchObject({ character: 'Mira', trust: '+2', affection: '1', feeling: 'grateful but shaken', why: 'Sage saved her life.' })
    const empty = parseFacts(JSON.stringify({ facts: [{ type: 'bond', character: 'Mira', trust: 0, message: 2, quote: 'came back for me' }] }), msgs)
    expect(empty.facts).toHaveLength(0)
    expect(empty.dropped).toBe(1)
  })
})

describe('bonds from Find memories', () => {
  it('suggests, then saves the change only on approval, with its source', async () => {
    const c = makeChat()
    answers.push(BOND_ANSWER)
    await memory.scan(c.id)
    // The scan prompt explains bonds.
    expect(requests[0].messages[0].content).toMatch(/"type":"bond"/)
    const [p] = memory.repo.listProposals()
    expect(p.kind).toBe('bond')
    expect(count('SELECT COUNT(*) AS n FROM bonds')).toBe(0) // nothing saved yet

    memory.repo.approve(p.id)
    const view = bonds.forChat(c.id, 'Sage', () => null)
    expect(view.bonds).toHaveLength(1)
    expect(view.bonds[0]).toMatchObject({ name: 'Mira', trust: 2, affection: 1, respect: 0, feeling: 'grateful but shaken' })
    expect(view.bonds[0].history[0].sources[0].excerpt).toMatch(/came back for me/)
    expect(count("SELECT COUNT(*) AS n FROM record_history WHERE record_table = 'bonds'")).toBe(1)
  })

  it('adds a new step on the next change and keeps the old one', async () => {
    const c = makeChat()
    answers.push(BOND_ANSWER)
    await memory.scan(c.id)
    memory.repo.approve(memory.repo.listProposals()[0].id)

    const u2 = chat.repo.addMessage(c.id, c.a, 'user', 'I tell her I only came back for the money.', null)
    chat.repo.addMessage(c.id, u2, 'assistant', '(Mira)\n"Of course you did."', null)
    answers.push(
      JSON.stringify({ facts: [{ type: 'bond', character: 'Mira', trust: -1, affection: '-3', respect: '-1', why: 'Sage said it was for money.', message: 2, quote: 'Of course you did' }] })
    )
    await memory.scan(c.id)
    // The second scan is told the bond so far.
    expect(requests[1].messages[1].content).toMatch(/BONDS SO FAR[\s\S]*Mira: trust \+2, affection \+1, respect 0/)
    const p = memory.repo.listProposals()[0]
    expect(p.action).toBe('update')
    expect(p.warnings.join(' ')).toMatch(/Now: Trust \+2/)
    memory.repo.approve(p.id)

    const [b] = bonds.forChat(c.id, 'Sage', () => null).bonds
    expect(b).toMatchObject({ trust: 1, affection: -2, respect: -1, feeling: 'grateful but shaken' })
    expect(b.history).toHaveLength(2)
    expect(b.history[0]).toMatchObject({ trustChange: -1, affectionChange: -3, respectChange: -1 })
    expect(count('SELECT COUNT(*) AS n FROM bonds WHERE superseded_by_id IS NULL')).toBe(1)
  })

  it('keeps bonds separate per chat', async () => {
    const one = makeChat('One')
    const two = makeChat('Two')
    answers.push(BOND_ANSWER)
    await memory.scan(one.id)
    memory.repo.approve(memory.repo.listProposals()[0].id)
    expect(bonds.forChat(one.id, 'Sage', () => null).bonds).toHaveLength(1)
    expect(bonds.forChat(two.id, 'Sage', () => null).bonds).toHaveLength(0)
    expect(bonds.forChat(two.id, 'Sage', () => null).otherCharacters.map((c) => c.name)).toContain('Mira')
  })

  it('never suggests bonds for the player', async () => {
    const c = makeChat()
    answers.push(JSON.stringify({ facts: [{ type: 'bond', character: 'Sage', trust: 2, message: 1, quote: 'I pull Mira out' }] }))
    const r = await memory.scan(c.id)
    expect(r.proposalsCreated).toBe(0)
  })

  it('refuses a bond for someone not in the world yet', async () => {
    const c = makeChat()
    answers.push(JSON.stringify({ facts: [{ type: 'bond', character: 'Tomas', trust: 1, message: 2, quote: 'you came back' }] }))
    await memory.scan(c.id)
    const p = memory.repo.listProposals()[0]
    expect(p.warnings.join(' ')).toMatch(/not in this world/)
    expect(() => memory.repo.approve(p.id)).toThrow(/not in this world/)
  })
})

describe('adjusting by hand', () => {
  it('saves exactly what you set, by you, and refuses no-change saves', () => {
    const c = makeChat()
    bonds.adjust(c.id, 'mira', { trust: 12, affection: -4, respect: 3, feeling: 'rival', why: 'Our history' })
    let [b] = bonds.forChat(c.id, 'Sage', () => null).bonds
    expect(b).toMatchObject({ trust: 10, affection: -4, respect: 3, feeling: 'rival' })
    expect(b.history[0].byYou).toBe(true)
    expect(() => bonds.adjust(c.id, 'mira', { trust: 10, affection: -4, respect: 3, feeling: 'rival', why: '' })).toThrow(/Nothing/)
    bonds.adjust(c.id, 'mira', { trust: 10, affection: -4, respect: 3, feeling: '', why: '' })
    ;[b] = bonds.forChat(c.id, 'Sage', () => null).bonds
    expect(b.feeling).toBe('')
    expect(b.history).toHaveLength(2)
  })

  it('cannot rewrite or delete history directly', () => {
    const c = makeChat()
    bonds.adjust(c.id, 'mira', { trust: 2, affection: 0, respect: 0, feeling: '', why: '' })
    expect(() => db().prepare('UPDATE bonds SET trust = 9').run()).toThrow(/rewritten/)
    expect(() => db().prepare('DELETE FROM bonds').run()).toThrow(/chat/)
  })
})

describe('deleting', () => {
  it('a chat deleted forever takes its bonds with it', async () => {
    const c = makeChat()
    answers.push(BOND_ANSWER)
    await memory.scan(c.id)
    memory.repo.approve(memory.repo.listProposals()[0].id)
    bonds.adjust(c.id, 'mira', { trust: 5, affection: 1, respect: 0, feeling: 'friend', why: '' })
    // The message the bond came from cannot be deleted on its own.
    expect(() => chat.repo.deleteMessage(c.id, c.a)).toThrow(/source/)
    chat.repo.deleteConversation(c.id)
    chat.repo.purgeConversation(c.id)
    expect(count('SELECT COUNT(*) AS n FROM bonds')).toBe(0)
    expect(count("SELECT COUNT(*) AS n FROM source_refs WHERE record_table = 'bonds'")).toBe(0)
    expect(count("SELECT COUNT(*) AS n FROM memory_proposals WHERE kind = 'bond' AND status = 'approved'")).toBe(1)
  })

  it('other approved memories still stop a chat being deleted forever', async () => {
    const c = makeChat()
    answers.push(JSON.stringify({ facts: [{ type: 'location', name: 'The Docks', kind: '', inside: '', summary: '', message: 1, quote: 'pull Mira out of the water' }] }))
    await memory.scan(c.id)
    memory.repo.approve(memory.repo.listProposals()[0].id)
    chat.repo.deleteConversation(c.id)
    expect(() => chat.repo.purgeConversation(c.id)).toThrow(/source/)
  })
})

describe('the narrator', () => {
  const narrator: NarratorProfile = {
    premise: '',
    style: '',
    defaultOpening: '',
    useMemories: false,
    presetId: 'none',
    genreIds: [],
    setting: '',
    tone: '',
    rules: '',
    lore: ''
  }

  it('is told how characters feel about you, in words and numbers', () => {
    const text = bondsSection([{ name: 'Mira', trust: -5, affection: 3, respect: 0, feeling: 'wary' }], 'Sage')!
    expect(text).toMatch(/How characters feel about Sage/)
    expect(text).toMatch(/Mira: distrusts them \(trust -5\), likes them \(affection \+3\), has no strong view of them \(respect 0\)\. In short: wary\./)
    expect(bondsSection([], 'Sage')).toBeNull()
    const prompt = buildNarratorPrompt({
      universeName: 'Harbour',
      universeDescription: '',
      narrator,
      userName: 'Sage',
      userPersona: '',
      memory: null,
      history: [{ role: 'user', content: 'Hello' }],
      contextTokens: 8000,
      maxTokens: 500,
      bonds: [{ name: 'Mira', trust: 2, affection: 0, respect: 0, feeling: '' }]
    })
    expect(prompt.messages[0].content).toMatch(/Mira: somewhat trusts them/)
  })

  it('gets the bonds of this chat when replying', async () => {
    const c = makeChat()
    bonds.adjust(c.id, 'mira', { trust: 8, affection: 6, respect: 2, feeling: 'devoted', why: '' })
    const prepared = await chat.preparePrompt(c.id, c.a)
    expect(prepared.prompt.messages[0].content).toMatch(/Mira: completely trusts them \(trust \+8\)[\s\S]*In short: devoted/)
  })
})
