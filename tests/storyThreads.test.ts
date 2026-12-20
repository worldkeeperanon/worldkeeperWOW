import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { MemoryService } from '../src/main/memory/memoryService'
import { WorldEditor } from '../src/main/memory/worldEditor'
import { parseFacts } from '../src/main/memory/parseFacts'
import { threadHints, threadSection, titleWords, MAX_THREADS } from '../src/main/chat/storyThreads'
import { buildNarratorPrompt } from '../src/main/chat/promptBuilder'
import { lineFor, pickMemories } from '../src/main/chat/memoryPicker'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'
import type { MemoryRecordView, NarratorProfile, WorldMemoryView } from '../src/shared/types'

let root: string
let universes: UniverseManager
let chat: ChatService
let memory: MemoryService
let editor: WorldEditor
let answers: string[]
let requests: CompletionRequest[]

async function fakeAi(req: CompletionRequest): Promise<CompletionResult> {
  requests.push(req)
  const text = answers.shift() ?? '{"facts":[]}'
  req.onText(text)
  return { text, finishReason: 'stop', stopped: false }
}

const db = () => universes.requireOpenDatabase()
const count = (sql: string, ...p: string[]) => Number((db().prepare(sql).get(...p) as { n: number }).n)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-threads-'))
  universes = new UniverseManager(join(root, 'Universes'))
  const settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  answers = []
  requests = []
  chat = new ChatService(universes, settings, async (req) => {
    req.onText('Aye.')
    return { text: 'Aye.', finishReason: 'stop', stopped: false }
  })
  memory = new MemoryService(universes, settings, () => {}, fakeAi)
  editor = new WorldEditor(db)
  const u = await universes.create({ name: 'Rivers', description: '' })
  await universes.open(u.id)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

function makeChat() {
  const view = chat.repo.createCharacterConversation({
    title: 'Ferry',
    newCharacter: { name: 'Mira', description: '', personality: '', scenario: '', greeting: 'The ferry leaves at dusk.', exampleDialogue: '' },
    userName: 'Sage'
  })
  const u = chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'I show Mira the black letter. Who sent it?', null)
  const a = chat.repo.addMessage(view.id, u, 'assistant', 'Mira goes pale. "I swear I will find out who sent this, before the festival."', null)
  return { id: view.id, u, a }
}

describe('reading story threads from the AI', () => {
  const messages = [{ id: 'm1', role: 'assistant' as const, content: 'Nobody knows who sent the black letter.' }]

  it('accepts "thread" and kinds like "mystery" as the type', () => {
    const r = parseFacts(
      JSON.stringify({
        facts: [
          { type: 'thread', title: 'Who sent the black letter?', kind: 'mystery', involves: ['Mira'], status: 'open', message: 1, quote: 'who sent the black letter' },
          { type: 'mystery', name: 'The sender', description: 'Unknown', message: 1, quote: 'Nobody knows' },
          { type: 'plot hook', title: 'Letter', status: 'Solved', outcome: 'It was Tomas.', message: 1, quote: 'black letter' }
        ]
      }),
      messages
    )
    expect(r.facts).toHaveLength(3)
    expect(r.facts[0]).toMatchObject({ kind: 'thread', fields: { title: 'Who sent the black letter?', type: 'mystery', involves: 'Mira' } })
    expect(r.facts[1].fields).toMatchObject({ title: 'The sender', type: 'mystery' })
    expect(r.facts[2].fields).toMatchObject({ resolution: 'It was Tomas.' })
  })
})

describe('story threads through Memory review', () => {
  it('opens a thread on approval, then resolves it when a later scan says so', async () => {
    const c = makeChat()
    answers.push(
      JSON.stringify({
        facts: [
          { type: 'thread', title: 'Who sent the black letter?', kind: 'mystery', description: 'A threat signed with a crow.', involves: ['Mira'], status: 'open', message: 1, quote: 'Who sent it?' },
          { type: 'thread', title: 'Mira will find the sender', kind: 'promise', involves: ['Mira'], status: 'open', message: 2, quote: 'I swear I will find out' }
        ]
      })
    )
    await memory.scan(c.id)
    for (const p of memory.repo.listProposals()) memory.repo.approve(p.id)
    let threads = memory.repo.worldMemory().threads
    expect(threads.map((t) => t.thread?.status)).toEqual(['open', 'open'])
    expect(threads[0].sources[0].conversationId).toBe(c.id)

    // The next scan is told which threads are open, so it can mark them resolved.
    const u2 = chat.repo.addMessage(c.id, c.a, 'user', 'So it was Tomas all along?', null)
    chat.repo.addMessage(c.id, u2, 'assistant', 'Tomas confesses: he sent the letter to scare the guild.', null)
    answers.push(
      JSON.stringify({
        facts: [
          { type: 'thread', title: 'who sent the black letter', status: 'resolved', resolution: 'Tomas sent it to scare the guild.', message: 2, quote: 'Tomas confesses' }
        ]
      })
    )
    await memory.scan(c.id)
    expect(requests[1].messages[1].content).toContain('OPEN STORY THREADS')
    expect(requests[1].messages[1].content).toContain('- Who sent the black letter?')

    const [p] = memory.repo.listProposals()
    expect(p).toMatchObject({ kind: 'thread', action: 'update', targetName: 'Who sent the black letter?' })
    expect(p.warnings.join(' ')).toMatch(/marks this thread as resolved/)
    memory.repo.approve(p.id)

    threads = memory.repo.worldMemory().threads
    const letter = threads.find((t) => t.title === 'Who sent the black letter?')!
    expect(letter.thread).toMatchObject({ status: 'resolved', resolution: 'Tomas sent it to scare the guild.', type: 'mystery' })
    expect(letter.body).toBe('A threat signed with a crow.') // the old details are kept
    expect(letter.sources).toHaveLength(2)
    expect(threads[0].title).toBe('Mira will find the sender') // open threads come first
    expect(count("SELECT COUNT(*) AS n FROM record_history WHERE record_table = 'story_threads' AND record_id = ?", letter.id)).toBe(2)
  })
})

describe('story threads in the world editor', () => {
  it('adds, resolves and reopens, keeping every step in History', () => {
    const id = editor.add('thread', { title: 'The cult plans something at the festival', type: 'Threat', status: 'open', resolution: 'ignored' })
    expect(editor.fields('thread', id)).toMatchObject({ type: 'threat', status: 'open', resolution: '' })
    expect(() => editor.add('thread', { title: 'the cult plans something at the festival.' })).toThrow(/already saved/)

    editor.edit('thread', id, { ...editor.fields('thread', id), status: 'resolved', resolution: 'Stopped at the shrine.' })
    let t = memory.repo.worldMemory().threads[0]
    expect(t.thread).toMatchObject({ status: 'resolved', resolution: 'Stopped at the shrine.' })
    expect(t.thread?.resolvedAt).toBeTruthy()

    editor.edit('thread', id, { ...editor.fields('thread', id), status: 'open' })
    t = memory.repo.worldMemory().threads[0]
    expect(t.thread).toMatchObject({ status: 'open', resolution: '', resolvedAt: null })
    const history = editor.historyOf('thread', id)
    expect(history.map((h) => h.fields?.status)).toEqual(['open', 'resolved', 'open'])

    memory.repo.removeRecord('thread', id)
    expect(memory.repo.worldMemory().threads).toHaveLength(0)
    expect(memory.repo.removedMemory().threads).toHaveLength(1)
  })
})

// ------------------------------------------------------------------ narrator

function thread(title: string, extra: Partial<MemoryRecordView> = {}, status: 'open' | 'resolved' = 'open'): MemoryRecordView {
  return {
    id: title,
    kind: 'thread',
    title,
    subtitle: '',
    body: '',
    notes: [],
    sources: [],
    createdAt: '',
    related: [],
    thread: { type: 'mystery', status, resolution: status === 'resolved' ? 'It was Tomas.' : '', resolvedAt: null, updatedAt: '' },
    ...extra
  }
}
const cost = (line: string) => Math.ceil(line.length / 3.5)
const empty: WorldMemoryView = { characters: [], locations: [], factions: [], relationships: [], events: [], worldState: [], knowledge: [], lore: [], threads: [] }
const NARRATOR: NarratorProfile = { presetId: 'classic', genreIds: [], premise: '', setting: '', tone: '', rules: '', lore: '', style: '', defaultOpening: '', useMemories: true }

describe('open threads for the narrator', () => {
  it('marks threads as quiet or in the scene', () => {
    const threads = [
      thread('Who sent the black letter?'),
      thread('The broken lighthouse lamp', { related: ['Old Hesk'] }),
      thread('Solved one', {}, 'resolved')
    ]
    expect(titleWords('Who sent the black letter?')).toEqual(['black', 'letter'])
    const hints = threadHints(threads, 'Old Hesk mutters about the black letter again.', 20, 8)
    expect(hints).toHaveLength(2) // resolved threads are left out
    expect(hints[0]).toMatchObject({ quiet: false, inScene: false })
    expect(hints[1]).toMatchObject({ quiet: true, inScene: true })
    // A short story has nothing "quiet" yet.
    expect(threadHints(threads, '', 3, 8).every((h) => !h.quiet)).toBe(true)
  })

  it('sends scene threads first, then quiet ones, up to the limit', () => {
    const many = Array.from({ length: 20 }, (_, i) => thread(`Riddle number ${i}`))
    many.push(thread('Hesk owes a favour', { related: ['Old Hesk'] }))
    const s = threadSection(many, 'Old Hesk waves.', 30, 8, 5000, cost)!
    expect(s.picks).toHaveLength(MAX_THREADS)
    expect(s.picks[0].title).toBe('Hesk owes a favour')
    expect(s.dropped).toBe(21 - MAX_THREADS)
    expect(s.text).toContain('(involves Old Hesk) [someone involved is here; quiet for a while')
    expect(s.text).toContain('quiet for a while')
    expect(threadSection([thread('Done', {}, 'resolved')], '', 30, 8, 5000, cost)).toBeNull()
  })

  it('puts open threads in the narrator prompt and resolved ones among memories', () => {
    const memory = { ...empty, threads: [thread('Who sent the black letter?', { body: 'Signed with a crow.' }), thread('The old debt', {}, 'resolved')] }
    const built = buildNarratorPrompt({
      universeName: 'U',
      universeDescription: '',
      narrator: NARRATOR,
      userName: 'Sage',
      userPersona: '',
      memory,
      history: [{ role: 'user', content: 'hi' }],
      contextTokens: 8192,
      maxTokens: 512
    })
    const system = built.messages[0].content
    expect(system).toContain('Open story threads')
    expect(system).toContain('- [Mystery] Who sent the black letter?: Signed with a crow.')
    expect(system).toContain('[Resolved thread] The old debt Resolved: It was Tomas.')
    expect(built.memoryPicks.map((p) => p.why)).toEqual(['thread', 'other'])
    expect(lineFor(memory.threads[1])).toBe('- [Resolved thread] The old debt Resolved: It was Tomas.')
    expect(pickMemories(memory, '', 5000, cost).picks.map((p) => p.title)).toEqual(['The old debt'])
  })
})
