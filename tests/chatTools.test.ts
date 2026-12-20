import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { BookmarkRepository, preview } from '../src/main/bookmarks/bookmarkRepository'
import {
  buildNarratorPrompt,
  cleanImpersonation,
  continueInstruction,
  impersonateInstruction,
  joinContinuation,
  looksCutOff,
  withInstruction
} from '../src/main/chat/promptBuilder'
import { searchMessages } from '../src/shared/chatSearch'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'
import type { MessageView, NarratorProfile } from '../src/shared/types'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let bookmarks: BookmarkRepository
let answers: Array<Partial<CompletionResult> & { text: string }>
let requests: CompletionRequest[]

const db = () => universes.requireOpenDatabase()

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-tools-'))
  universes = new UniverseManager(join(root, 'Universes'))
  settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  answers = []
  requests = []
  chat = new ChatService(universes, settings, async (req) => {
    requests.push(req)
    const a = answers.shift() ?? { text: '(Narrator)\nThe tide turns.' }
    req.onText(a.text)
    return { finishReason: 'stop', stopped: false, ...a }
  })
  bookmarks = new BookmarkRepository(db)
  const u = await universes.create({ name: 'Harbour', description: '' })
  await universes.open(u.id)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

function makeChat() {
  const view = chat.repo.createConversation({ title: 'Docks', userName: 'Sage', userPersona: '', openingScene: '(Narrator)\nThe docks are quiet.' })
  const first = view.messages[0].id
  const u = chat.repo.addMessage(view.id, first, 'user', 'I pull Mira out of the water.', null)
  const a = chat.repo.addMessage(view.id, u, 'assistant', '(Mira)\n"You came back for me."', null)
  return { id: view.id, first, u, a }
}

describe('Continue', () => {
  it('saves the longer reply as a new version and keeps the old one', async () => {
    const c = makeChat()
    answers.push({ text: '(Narrator)\nSirens wail somewhere up the hill.' })
    const streamed: string[] = []
    const view = await chat.continueReply({ requestId: 'r1', conversationId: c.id, messageId: c.a }, (t) => streamed.push(t))
    const last = view.messages.at(-1)!
    expect(last.content).toBe('(Mira)\n"You came back for me."\n\n(Narrator)\nSirens wail somewhere up the hill.')
    expect(last.siblingCount).toBe(2)
    expect(last.generation?.continued).toBe(true)
    expect(last.revisionOfId).toBe(c.a)
    // The stream shows the whole longer reply, not only the new part.
    expect(streamed.at(-1)).toBe(last.content)
    // The prompt ends with the reply, then the note asking to continue it.
    const sent = requests[0].messages
    expect(sent.at(-2)).toEqual({ role: 'assistant', content: '(Mira)\n"You came back for me."' })
    expect(sent.at(-1)!.role).toBe('user')
    expect(sent.at(-1)!.content).toMatch(/Continue your last reply/)
  })

  it('adds (Narrator) when new narration follows a character', async () => {
    const c = makeChat()
    answers.push({ text: 'The water is cold.' })
    const view = await chat.continueReply({ requestId: 'r1', conversationId: c.id, messageId: c.a }, () => {})
    expect(view.messages.at(-1)!.content).toMatch(/"You came back for me\."\n\n\(Narrator\)\nThe water is cold\.$/)
  })

  it('finishes a reply that was cut off mid-sentence in the same line', async () => {
    const c = makeChat()
    const cut = chat.repo.addMessage(c.id, c.u, 'assistant', '(Narrator)\nThe ferry drifts towards the', { finishReason: 'length' })
    answers.push({ text: 'lighthouse.' })
    const view = await chat.continueReply({ requestId: 'r1', conversationId: c.id, messageId: cut }, () => {})
    expect(view.messages.at(-1)!.content).toBe('(Narrator)\nThe ferry drifts towards the lighthouse.')
    expect(requests[0].messages.at(-1)!.content).toMatch(/cut off/)
  })

  it('refuses your own messages and saves nothing when the AI adds nothing', async () => {
    const c = makeChat()
    await expect(chat.continueReply({ requestId: 'r1', conversationId: c.id, messageId: c.u }, () => {})).rejects.toThrow(/AI replies/)
    answers.push({ text: '   ' })
    await expect(chat.continueReply({ requestId: 'r2', conversationId: c.id, messageId: c.a }, () => {})).rejects.toThrow(/nothing to add/)
    expect(chat.repo.getConversation(c.id).messages.at(-1)!.siblingCount).toBe(1)
  })
})

describe('Impersonate', () => {
  it('writes your next message without saving anything, building on your idea', async () => {
    const c = makeChat()
    answers.push({ text: '(Sage)\nI wrap my jacket around her shoulders. "Of course I did."' })
    const text = await chat.impersonate({ requestId: 'r1', conversationId: c.id, hint: 'give her my jacket' }, () => {})
    expect(text).toBe('I wrap my jacket around her shoulders. "Of course I did."')
    expect(chat.repo.getConversation(c.id).messages).toHaveLength(3)
    const note = requests[0].messages.at(-1)!
    expect(note.role).toBe('user')
    expect(note.content).toMatch(/write as Sage/)
    expect(note.content).toMatch(/give her my jacket/)
  })

  it('joins the note to your message when the chat ends with yours (no two user turns in a row)', async () => {
    const c = makeChat()
    const mine = chat.repo.addMessage(c.id, c.a, 'user', 'I nod.', null)
    expect(mine).toBeTruthy()
    answers.push({ text: 'Sage: I smile.' })
    expect(await chat.impersonate({ requestId: 'r1', conversationId: c.id, hint: '' }, () => {})).toBe('I smile.')
    const sent = requests[0].messages
    expect(sent.at(-1)!.content).toMatch(/^I nod\.\n\n\[Out of character/)
    expect(sent.filter((m) => m.role === 'user').length).toBe(2)
  })
})

describe('prompt helpers', () => {
  it('withInstruction never leaves two user messages in a row', () => {
    expect(withInstruction([{ role: 'assistant', content: 'a' }], 'n').at(-1)).toEqual({ role: 'user', content: 'n' })
    expect(withInstruction([{ role: 'user', content: 'u' }], 'n')).toEqual([{ role: 'user', content: 'u\n\nn' }])
  })

  it('tells cut-off replies from finished ones', () => {
    expect(looksCutOff('She turns towards the')).toBe(true)
    expect(looksCutOff('"Go."')).toBe(false)
    expect(looksCutOff('(She nods)')).toBe(false)
    expect(joinContinuation('The rain', ', cold and heavy, falls.', true)).toBe('The rain, cold and heavy, falls.')
    expect(joinContinuation('(Narrator)\nRain falls.', '(Mira)\n"Run."', true)).toBe('(Narrator)\nRain falls.\n\n(Mira)\n"Run."')
  })

  it('cleans labels from impersonated text but keeps actions', () => {
    expect(cleanImpersonation('(Sage)\n(I sigh)\n"Fine."', 'Sage')).toBe('(I sigh)\n"Fine."')
    expect(cleanImpersonation('**Sage:** I wave.', 'Sage')).toBe('I wave.')
    expect(cleanImpersonation('(Mira)\n"No."', 'Sage')).toBe('(Mira)\n"No."')
  })

  it('writes the notes for both tools', () => {
    expect(continueInstruction('Sage', true, false)).toMatch(/\(Name\) block format/)
    expect(impersonateInstruction('Sage', '')).not.toMatch(/idea/)
    expect(impersonateInstruction('Sage', 'run').endsWith(']')).toBe(true)
  })
})

describe('Prompt preview', () => {
  const narrator: NarratorProfile = {
    presetId: 'classic', style: '', useMemories: true, premise: 'A rainy harbour town.', setting: '', tone: '', rules: '', lore: ''
  } as NarratorProfile

  it('lists the parts of the instructions with sizes that add up', () => {
    const built = buildNarratorPrompt({
      universeName: 'Harbour', universeDescription: '', narrator, userName: 'Sage', userPersona: 'A ferry mechanic.',
      memory: null, history: [{ role: 'user', content: 'Hello' }], contextTokens: 8192, maxTokens: 512
    })
    const labels = built.parts.map((p) => p.label)
    expect(labels).toContain('Instructions')
    expect(labels).toContain('World & lore')
    expect(labels).toContain('You (your persona)')
    // "Instructions" appears once, with both instruction blocks added together.
    expect(labels.filter((l) => l === 'Instructions')).toHaveLength(1)
    const sum = built.parts.reduce((n, p) => n + p.tokens, 0)
    expect(Math.abs(sum - Math.ceil(built.messages[0].content.length / 3.5))).toBeLessThan(built.parts.length + 2)
  })

  it('shows what would be sent, including the unsent draft', async () => {
    const c = makeChat()
    const p = await chat.previewPrompt(c.id, 'I look around.')
    expect(p.includesDraft).toBe(true)
    expect(p.messages.at(-1)).toMatchObject({ role: 'user', content: 'I look around.' })
    expect(p.messages[0].role).toBe('system')
    expect(p.totalTokens).toBe(p.messages.reduce((n, m) => n + m.tokens, 0))
    expect(p.historySent).toBe(p.messages.length - 1)
    // Nothing was saved and nothing was sent to the AI.
    expect(chat.repo.getConversation(c.id).messages).toHaveLength(3)
    expect(requests).toHaveLength(0)
  })
})

describe('bookmarks', () => {
  it('adds, names and removes bookmarks, one per message', () => {
    const c = makeChat()
    const id = bookmarks.add(c.id, c.a)
    expect(bookmarks.add(c.id, c.a, 'Rescue')).toBe(id)
    const list = bookmarks.forChat(c.id, [c.first, c.u, c.a])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ label: 'Rescue', onScreen: true, role: 'assistant', preview: '"You came back for me."' })
    bookmarks.setLabel(id, '  Saved her  ')
    expect(bookmarks.forChat(c.id, [])[0]).toMatchObject({ label: 'Saved her', onScreen: false })
    bookmarks.remove(id)
    expect(bookmarks.forChat(c.id, [])).toHaveLength(0)
  })

  it('go away with their message, and refuse messages of other chats', () => {
    const c = makeChat()
    bookmarks.add(c.id, c.a)
    chat.repo.deleteMessage(c.id, c.u)
    expect(bookmarks.forChat(c.id, [])).toHaveLength(0)
    const other = chat.repo.createConversation({ title: 'Other', userName: 'Sage', userPersona: '', openingScene: '' })
    expect(() => bookmarks.add(other.id, c.first)).toThrow(/no longer exists/)
  })

  it('go away when the chat is deleted forever', () => {
    const c = makeChat()
    bookmarks.add(c.id, c.a)
    chat.repo.deleteConversation(c.id)
    chat.repo.purgeConversation(c.id)
    expect(Number((db().prepare('SELECT COUNT(*) AS n FROM bookmarks').get() as { n: number }).n)).toBe(0)
  })

  it('previews skip speaker labels', () => {
    expect(preview('(Narrator)\nRain.\n\n(Mira)\n(She sighs)\n"Go."')).toBe('Rain. (She sighs) "Go."')
  })
})

describe('chat search', () => {
  const msg = (id: string, content: string, role: MessageView['role'] = 'assistant') =>
    ({ id, content, role, parentId: null, createdAt: '', revisionOfId: null, siblingIndex: 1, siblingCount: 1, siblingIds: [id], generation: null, speakerName: null, speakerPortrait: null }) as MessageView

  it('finds messages with every word, newest first, ignoring labels and case', () => {
    const messages = [msg('a', '(Mira)\n"The lighthouse is dark."'), msg('b', 'I walk to the LIGHTHOUSE door.', 'user'), msg('c', '(Narrator)\nRain.')]
    expect(searchMessages(messages, 'lighthouse').map((r) => r.message.id)).toEqual(['b', 'a'])
    expect(searchMessages(messages, 'dark lighthouse').map((r) => r.message.id)).toEqual(['a'])
    expect(searchMessages(messages, 'mira')).toHaveLength(0)
    expect(searchMessages(messages, '  ')).toHaveLength(0)
  })
})
