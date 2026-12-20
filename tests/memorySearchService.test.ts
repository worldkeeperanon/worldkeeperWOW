import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { UniverseManager } from '../src/main/universes/universeManager'
import { MemoryRepository } from '../src/main/memory/memoryRepository'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { MemorySearch } from '../src/main/search/memorySearch'
import { LocalModelManager } from '../src/main/search/localModel'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'

// A pretend embeddings server: each text becomes a vector of which "topics" it
// mentions, so "blade" and "katana" end up close together.
const TOPICS = [/blade|katana|sword/i, /tavern|ale|drink|pie/i, /sea|wave|ship|storm/i, /debt|owe|money/i]
function fakeVector(text: string): number[] {
  return [...TOPICS.map((t) => (t.test(text) ? 1 : 0)), 0.1]
}

describe('memory search in a real universe', () => {
  let root: string
  let universes: UniverseManager
  let settings: SettingsStore
  let server: Server
  let requests: string[][]
  let search: MemorySearch
  let failNext = false
  let delayMs = 0

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'worldkeeper-search-'))
    requests = []
    delayMs = 0
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', async () => {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
        if (failNext) {
          failNext = false
          res.writeHead(404).end()
          return
        }
        const { input } = JSON.parse(body) as { input: string[] }
        requests.push(input)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: fakeVector(t) })) }))
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as AddressInfo).port

    universes = new UniverseManager(join(root, 'Universes'))
    const u = await universes.create({ name: 'Port Salt', description: '' })
    await universes.open(u.id)
    const db = universes.requireOpenDatabase()
    db.prepare(
      `INSERT INTO characters (id, name, summary) VALUES
        ('c1', 'Mira Vance', 'Runs the Gilded Eel tavern.'),
        ('c2', 'Ilsa Dorne', 'Smuggler captain who owes money to the Guild.')`
    ).run()
    db.prepare(
      `INSERT INTO lore_entries (id, title, content) VALUES
        ('l1', 'Kurogane', 'A cursed katana forged long ago.'),
        ('l2', 'The Drowned Bell', 'A bell rings under the waves before a storm.')`
    ).run()

    settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
    await settings.update({ ai: { baseUrl: `http://127.0.0.1:${port}/v1` }, memory: { search: 'server' } })
    const repo = new MemoryRepository(() => universes.requireOpenDatabase())
    search = new MemorySearch(universes, settings, new LocalModelManager(join(root, 'Models')), () => repo.worldMemory())
  })

  afterEach(async () => {
    universes.close()
    await new Promise((r) => server.close(r))
    rmSync(root, { recursive: true, force: true })
  })

  it('finds memories by meaning and keeps their fingerprints in the universe database', async () => {
    const repo = new MemoryRepository(() => universes.requireOpenDatabase())
    const found = await search.relevance(repo.worldMemory(), ['You grip the old blade.'])
    expect(found.method).toBe('meaning')
    const best = [...found.scores.entries()].sort((a, b) => b[1] - a[1])[0][0]
    expect(best).toBe('lore:l1')

    const db = universes.requireOpenDatabase()
    const saved = db.prepare('SELECT COUNT(*) AS n FROM memory_vectors').get() as { n: number }
    expect(saved.n).toBe(4)

    // Second time: only the scene is sent, the memories' fingerprints are reused.
    requests = []
    await search.relevance(repo.worldMemory(), ['A storm rolls in from the sea.'])
    expect(requests.flat()).toEqual(['A storm rolls in from the sea.'])

    // Editing a memory makes a new fingerprint for that memory only.
    db.prepare("UPDATE lore_entries SET content = 'A katana that hums near blood.' WHERE id = 'l1'").run()
    requests = []
    await search.relevance(repo.worldMemory(), ['Hello.'])
    expect(requests[0]).toHaveLength(1)
    expect(requests[0][0]).toContain('hums near blood')
  })

  it('falls back to keywords when the server has no embeddings, and says why', async () => {
    const repo = new MemoryRepository(() => universes.requireOpenDatabase())
    failNext = true
    const found = await search.relevance(repo.worldMemory(), ['Anyone selling katana polish?'])
    expect(found.method).toBe('keywords')
    expect(found.scores.get('lore:l1')).toBeGreaterThan(0)
    expect(search.status().problem).toMatch(/keywords were used instead.*embeddings model/)
  })

  it('gives the narrator memories that fit the scene and remembers which ones', async () => {
    let sent: CompletionRequest | null = null
    const chat = new ChatService(universes, settings, async (req): Promise<CompletionResult> => {
      sent = req
      return { text: '(Narrator)\nThe blade hums.', finishReason: 'stop', stopped: false }
    })
    chat.search = search
    const view = chat.repo.createConversation({ title: '', userName: 'Ayame', userPersona: '', openingScene: '' })
    const msg = chat.repo.addMessage(view.id, null, 'user', 'I draw the old blade from its sheath.', null)
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: msg }, () => {})
    expect(sent!.messages[0].content).toContain('Kurogane')
    const picks = chat.memoryPicks(view.id)!
    expect(picks.method).toBe('meaning')
    expect(picks.picks.find((p) => p.title === 'Kurogane')?.why).toBe('related')
  })

  it('never writes fingerprints into another universe', async () => {
    const repo = new MemoryRepository(() => universes.requireOpenDatabase())
    const memory = repo.worldMemory()
    // Long enough that the other universe is surely open before the answer comes back,
    // even on a slow machine.
    delayMs = 3000
    const pending = search.relevance(memory, ['The blade.'])
    const other = await universes.create({ name: 'Other', description: '' })
    await universes.open(other.id)
    const found = await pending
    expect(found.method).toBe('keywords')
    const db = universes.requireOpenDatabase()
    expect((db.prepare('SELECT COUNT(*) AS n FROM memory_vectors').get() as { n: number }).n).toBe(0)
    delayMs = 0
  })
})
