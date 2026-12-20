import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { buildNarratorPrompt, buildPrompt, estimateTokens } from '../src/main/chat/promptBuilder'
import { SseParser } from '../src/main/ai/chatCompletion'
import { LATEST_SCHEMA_VERSION } from '../src/main/database/migrations'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'
import type { CharacterCardInput } from '../src/shared/types'

const MIRA: CharacterCardInput = {
  name: 'Mira',
  description: 'A ferry captain on the {{char}} river.',
  personality: 'Dry humour, loyal.',
  scenario: '{{user}} boards her ferry at dusk.',
  greeting: 'Evening, {{user}}. Fare is two coins.',
  exampleDialogue: ''
}

let root: string
let universes: UniverseManager
let settings: SettingsStore
let replies: string[]
let lastRequest: CompletionRequest | null
let chat: ChatService

// A fake AI server: streams the next queued reply in two pieces.
async function fakeStream(req: CompletionRequest): Promise<CompletionResult> {
  lastRequest = req
  const text = replies.shift() ?? 'ok'
  const half = Math.ceil(text.length / 2)
  req.onText(text.slice(0, half))
  req.onText(text)
  return { text, finishReason: 'stop', stopped: false }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-chat-'))
  universes = new UniverseManager(join(root, 'Universes'))
  settings = new SettingsStore(join(root, 'settings.json'), {
    isAvailable: () => false,
    encrypt: (s) => s,
    decrypt: (s) => s
  })
  replies = []
  lastRequest = null
  chat = new ChatService(universes, settings, fakeStream)
  const u = await universes.create({ name: 'Rivers', description: '' })
  await universes.open(u.id)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('chat repository', () => {
  it('creates a chat with the greeting as the first message', () => {
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    expect(view.title).toBe('Chat with Mira')
    expect(view.character?.name).toBe('Mira')
    expect(view.messages.map((m) => [m.role, m.content])).toEqual([['assistant', 'Evening, Sage. Fare is two coins.']])
    expect(chat.repo.listConversations()[0].messageCount).toBe(1)
  })

  it('rerolls and edits as sibling versions, keeping the originals', async () => {
    const view = chat.repo.createCharacterConversation({ title: 'Ferry', newCharacter: MIRA, userName: 'Sage' })
    const greeting = view.messages[0]
    const afterSend = (() => {
      chat.repo.addMessage(view.id, greeting.id, 'user', 'Here you go.', null)
      return chat.repo.getConversation(view.id)
    })()
    const userMsg = afterSend.messages[1]

    replies.push('Thanks.', 'Much obliged.')
    await chat.generate({ requestId: 'a', conversationId: view.id, parentId: userMsg.id }, () => {})
    let current = await chat.generate({ requestId: 'b', conversationId: view.id, parentId: userMsg.id }, () => {})
    const reply = current.messages[2]
    expect(reply.content).toBe('Much obliged.')
    expect([reply.siblingIndex, reply.siblingCount]).toEqual([2, 2])

    // Flip back to the first version.
    current = chat.repo.getConversation(view.id)
    chat.repo.selectBranch(view.id, reply.siblingIds[0])
    current = chat.repo.getConversation(view.id)
    expect(current.messages[2].content).toBe('Thanks.')

    // Editing the user message forks the conversation; the old branch survives.
    chat.repo.editMessage(view.id, userMsg.id, 'Here, keep the change.')
    current = chat.repo.getConversation(view.id)
    expect(current.messages).toHaveLength(2)
    expect(current.messages[1].content).toBe('Here, keep the change.')
    expect(current.messages[1].revisionOfId).toBe(userMsg.id)
    expect(current.messages[1].siblingCount).toBe(2)

    // Going back to the original user message also brings back its newest reply.
    chat.repo.selectBranch(view.id, userMsg.id)
    current = chat.repo.getConversation(view.id)
    expect(current.messages.map((m) => m.content)).toEqual([
      'Evening, Sage. Fare is two coins.',
      'Here you go.',
      'Much obliged.'
    ])
  })

  it('refuses to rewrite a message, or delete outside the Delete button', () => {
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    const db = universes.requireOpenDatabase()
    expect(() => db.prepare("UPDATE messages SET content = 'changed' WHERE id = ?").run(view.messages[0].id)).toThrow(
      /cannot be rewritten/
    )
    expect(() => db.prepare('DELETE FROM messages').run()).toThrow(/Delete button/)
    expect(() => db.prepare('DELETE FROM conversations').run()).toThrow(/Delete button/)
  })

  it('deleting a message removes it and the replies after it, keeping other versions', async () => {
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'Hi', null)
    const userId = chat.repo.getConversation(view.id).messages[1].id
    replies.push('One', 'Two', 'Three')
    await chat.generate({ requestId: 'a', conversationId: view.id, parentId: userId }, () => {})
    await chat.generate({ requestId: 'b', conversationId: view.id, parentId: userId }, () => {})
    let current = chat.repo.getConversation(view.id)
    chat.repo.addMessage(view.id, current.messages[2].id, 'user', 'Reply to Two', null)
    current = chat.repo.getConversation(view.id)
    await chat.generate({ requestId: 'c', conversationId: view.id, parentId: current.messages[3].id }, () => {})

    // Deleting "Two" also removes the two messages after it; "One" is shown instead.
    current = chat.repo.getConversation(view.id)
    expect(chat.repo.deleteMessage(view.id, current.messages[2].id)).toBe(3)
    current = chat.repo.getConversation(view.id)
    expect(current.messages.map((m) => m.content)).toEqual(['Evening, Sage. Fare is two coins.', 'Hi', 'One'])
    expect(current.messages[2].siblingCount).toBe(1)

    // Deleting the only version steps back to the parent.
    chat.repo.deleteMessage(view.id, current.messages[2].id)
    current = chat.repo.getConversation(view.id)
    expect(current.messages.map((m) => m.content)).toEqual(['Evening, Sage. Fare is two coins.', 'Hi'])
    const db = universes.requireOpenDatabase()
    expect((db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n).toBe(2)
    // The delete flag is switched off again afterwards.
    expect(db.prepare("SELECT value FROM meta WHERE key = 'allow_delete'").get()).toBeUndefined()
  })

  it('deleting an edited original keeps the edited copy', () => {
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'Original', null)
    const original = chat.repo.getConversation(view.id).messages[1]
    chat.repo.editMessage(view.id, original.id, 'Edited')
    chat.repo.deleteMessage(view.id, original.id)
    const current = chat.repo.getConversation(view.id)
    expect(current.messages[1].content).toBe('Edited')
    expect(current.messages[1].revisionOfId).toBeNull()
  })

  it('deleted chats go to Recently deleted, can be restored, or deleted forever', () => {
    const a = chat.repo.createCharacterConversation({ title: 'Keep', newCharacter: MIRA, userName: 'Sage' })
    const b = chat.repo.createCharacterConversation({ title: 'Bin me', characterId: a.character!.id, userName: 'Sage' })
    chat.repo.deleteConversation(b.id)
    expect(chat.repo.listConversations().map((c) => c.title)).toEqual(['Keep'])
    expect(chat.repo.listConversations(true).map((c) => c.title)).toEqual(['Bin me'])

    chat.repo.restoreConversation(b.id)
    expect(chat.repo.listConversations()).toHaveLength(2)

    expect(() => chat.repo.purgeConversation(b.id)).toThrow(/Recently deleted/)
    chat.repo.deleteConversation(b.id)
    chat.repo.purgeConversation(b.id)
    expect(chat.repo.listConversations(true)).toHaveLength(0)
    const db = universes.requireOpenDatabase()
    expect((db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').get(b.id) as { n: number }).n).toBe(0)
    // The character and the other chat are untouched.
    expect(chat.repo.getConversation(a.id).messages).toHaveLength(1)
  })

  it('refuses to delete a message that a saved memory uses as its source', () => {
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    const db = universes.requireOpenDatabase()
    db.prepare(
      "INSERT INTO source_refs (id, record_table, record_id, source_type, source_id) VALUES ('s1', 'characters', 'x', 'message', ?)"
    ).run(view.messages[0].id)
    expect(() => chat.repo.deleteMessage(view.id, view.messages[0].id)).toThrow(/source/)
  })

  it('records character changes in record_history', () => {
    const card = chat.repo.saveCharacter(MIRA)
    chat.repo.saveCharacter({ ...card, personality: 'Grumpy.' })
    const db = universes.requireOpenDatabase()
    const rows = db
      .prepare("SELECT change_type FROM record_history WHERE record_table = 'characters' ORDER BY id")
      .all() as Array<{ change_type: string }>
    expect(rows.map((r) => r.change_type)).toEqual(['create', 'update'])
    expect(chat.repo.getCharacter(card.id)?.personality).toBe('Grumpy.')
  })
})

describe('chat service', () => {
  it('streams text and sends the character card as the system prompt', async () => {
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'Hello', null)
    const parentId = chat.repo.getConversation(view.id).messages[1].id
    replies.push('Hello yourself.')
    const seen: string[] = []
    const result = await chat.generate({ requestId: 'r', conversationId: view.id, parentId }, (t) => seen.push(t))
    expect(seen).toEqual(['Hello yo', 'Hello yourself.'])
    expect(result.messages.at(-1)?.content).toBe('Hello yourself.')
    expect(result.messages.at(-1)?.generation?.finishReason).toBe('stop')
    const system = lastRequest!.messages[0]
    expect(system.role).toBe('system')
    expect(system.content).toContain('Sage boards her ferry')
    expect(lastRequest!.messages.slice(1).map((m) => m.role)).toEqual(['assistant', 'user'])
  })

  it('does not save a reply if the universe was closed meanwhile', async () => {
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    const slow = new ChatService(universes, settings, async () => {
      universes.close() // the user closes the universe while the AI is writing
      return { text: 'Too late', finishReason: 'stop', stopped: false }
    })
    await expect(
      slow.generate({ requestId: 'x', conversationId: view.id, parentId: view.messages[0].id }, () => {})
    ).rejects.toThrow(/not saved/)
  })
})

describe('prompt builder', () => {
  const card = { id: '1', ...MIRA }
  it('drops the oldest messages when the history is too long', () => {
    const history = Array.from({ length: 50 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: `message ${i} `.repeat(20)
    }))
    const built = buildPrompt({ character: card, userName: 'Sage', history, contextTokens: 1024, maxTokens: 200 })
    expect(built.droppedMessages).toBeGreaterThan(0)
    expect(built.messages.at(-1)?.content).toContain('message 49')
    const total = built.messages.reduce((n, m) => n + estimateTokens(m.content), 0)
    expect(total).toBeLessThanOrEqual(1024 - 200)
  })
})

describe('SSE parser', () => {
  it('handles events split across network chunks', () => {
    const parser = new SseParser()
    expect(parser.push('data: {"a"')).toEqual([])
    expect(parser.push(':1}\n\ndata: [DO')).toEqual(['{"a":1}'])
    expect(parser.push('NE]\r\n\r\n')).toEqual(['[DONE]'])
  })
})

describe('upgrading an existing universe', () => {
  it('adds the chat tables to a milestone 1 database and keeps a backup', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const { readdirSync } = await import('node:fs')
    const { MIGRATIONS } = await import('../src/main/database/migrations')
    const u = await universes.create({ name: 'Old', description: '' })
    universes.close()
    // Turn the new database back into a milestone 1 one: rebuild it with only migration 1.
    const folder = join(root, 'Universes', u.id)
    const dbPath = join(folder, 'world.db')
    rmSync(dbPath)
    const db = new DatabaseSync(dbPath)
    db.exec(MIGRATIONS[0].sql)
    db.exec('PRAGMA user_version = 1;')
    db.prepare("INSERT INTO meta (key, value) VALUES ('universe_id', ?)").run(u.id)
    db.close()

    const info = await universes.open(u.id)
    expect(info.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(readdirSync(folder).some((f) => f.startsWith('world.backup-v1-'))).toBe(true)
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    expect(view.messages).toHaveLength(1)
  })
})

describe('narrator chats', () => {
  it('starts a narrator chat with the opening scene as the narrator', () => {
    chat.repo.saveNarrator({ premise: 'A river kingdom.', style: '', defaultOpening: 'Rain falls on {{user}}.', useMemories: true })
    const withDefault = chat.repo.createConversation({ title: '', userName: 'Ayame', userPersona: 'A wandering sorcerer.', openingScene: '' })
    expect(withDefault.mode).toBe('narrator')
    expect(withDefault.character).toBeNull()
    expect(withDefault.userPersona).toBe('A wandering sorcerer.')
    expect(withDefault.messages.map((m) => [m.role, m.content])).toEqual([['assistant', 'Rain falls on Ayame.']])

    const own = chat.repo.createConversation({ title: 'Docks', userName: 'Ayame', userPersona: '', openingScene: '(Narrator)\nThe docks are quiet.' })
    expect(own.messages[0].content).toBe('(Narrator)\nThe docks are quiet.')
    expect(chat.repo.listConversations().find((c) => c.id === own.id)?.mode).toBe('narrator')
  })

  it('asks the AI to narrate with labels, never speak for the player, and know saved memories', async () => {
    chat.repo.saveNarrator({ premise: 'Spirit energy is real.', style: 'Playful banter.', defaultOpening: '', useMemories: true })
    const db = universes.requireOpenDatabase()
    db.prepare("INSERT INTO characters (id, name, summary) VALUES ('c1', 'Aurel Corvin', 'The strongest sorcerer.')").run()
    const view = chat.repo.createConversation({ title: '', userName: 'Ayame', userPersona: 'New teacher.', openingScene: '' })
    chat.repo.addMessage(view.id, null, 'user', 'I walk in.', null)
    const userId = chat.repo.getConversation(view.id).messages[0].id
    replies.push('(Narrator)\nThe room goes quiet.')
    const after = await chat.generate({ requestId: 'n', conversationId: view.id, parentId: userId }, () => {})

    const system = lastRequest!.messages[0].content
    expect(system).toContain('You are the Narrator')
    expect(system).toContain("Never write Ayame's words")
    expect(system).toContain('(Narrator)')
    expect(system).toContain('Spirit energy is real.')
    expect(system).toContain('Playful banter.')
    expect(system).toContain('Ayame (played by the user):\nNew teacher.')
    expect(system).toContain('[Character] Aurel Corvin: The strongest sorcerer.')
    expect(after.messages.at(-1)!.content).toBe('(Narrator)\nThe room goes quiet.')

    // Switching memories off leaves them out.
    chat.repo.saveNarrator({ ...chat.repo.getNarrator(), useMemories: false })
    replies.push('ok')
    await chat.generate({ requestId: 'n2', conversationId: view.id, parentId: userId }, () => {})
    expect(lastRequest!.messages[0].content).not.toContain('Aurel Corvin')
  })

  it('leaves memories out when they do not fit, keeping the newest events', () => {
    const memory = {
      lore: [],
      threads: [],
      characters: [],
      locations: [],
      factions: [],
      relationships: [],
      knowledge: [],
      worldState: [],
      events: Array.from({ length: 200 }, (_, i) => ({
        id: String(i), kind: 'event' as const, title: `Event ${i}`, subtitle: '', body: 'x'.repeat(200), notes: [], sources: [], createdAt: ''
      }))
    }
    const built = buildNarratorPrompt({
      universeName: 'U', universeDescription: '', narrator: { presetId: '', genreIds: [], premise: '', setting: '', tone: '', rules: '', lore: '', style: '', defaultOpening: '', useMemories: true },
      userName: 'Ayame', userPersona: '', memory, history: [{ role: 'user', content: 'hi' }], contextTokens: 4096, maxTokens: 512
    })
    expect(built.memoriesIncluded).toBeGreaterThan(0)
    expect(built.memoriesDropped).toBeGreaterThan(0)
    expect(built.messages[0].content).toContain('Event 199')
    expect(built.messages[0].content).not.toContain('Event 0:')
  })

  it('renames you in an existing chat and keeps the old name in history', () => {
    const view = chat.repo.createConversation({ title: '', userName: 'You', userPersona: '', openingScene: '' })
    const renamed = chat.repo.updatePlayer(view.id, { userName: 'Ayame', userPersona: 'Tall.' })
    expect(renamed.userName).toBe('Ayame')
    expect(renamed.userPersona).toBe('Tall.')
    const db = universes.requireOpenDatabase()
    const row = db.prepare("SELECT before_json FROM record_history WHERE record_table = 'conversations' AND record_id = ?").get(view.id) as { before_json: string }
    expect(JSON.parse(row.before_json).userName).toBe('You')
    expect(() => chat.repo.updatePlayer(view.id, { userName: 'x'.repeat(61), userPersona: '' })).toThrow(/at most/)
  })

  it('keeps every version of the narrator in history', () => {
    chat.repo.saveNarrator({ premise: 'One', style: '', defaultOpening: '', useMemories: true })
    chat.repo.saveNarrator({ premise: 'Two', style: '', defaultOpening: '', useMemories: true })
    expect(chat.repo.getNarrator().premise).toBe('Two')
    const db = universes.requireOpenDatabase()
    const rows = db.prepare("SELECT after_json FROM record_history WHERE record_table = 'narrator_profile' ORDER BY id").all() as Array<{ after_json: string }>
    expect(rows.map((r) => JSON.parse(r.after_json).premise)).toEqual(['One', 'Two'])
    expect(() => db.prepare('DELETE FROM narrator_profile').run()).toThrow(/cannot be deleted/)
  })

  it('older character chats still work', () => {
    const view = chat.repo.createCharacterConversation({ title: '', newCharacter: MIRA, userName: 'Sage' })
    expect(view.mode).toBe('character')
    expect(view.character?.name).toBe('Mira')
  })
})
