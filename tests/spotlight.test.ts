import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { parseSpotlight, spotlightView, type SpotlightCandidate } from '../src/shared/spotlight'
import type { CompletionRequest } from '../src/main/ai/chatCompletion'

const liesel: SpotlightCandidate = { id: 'k', name: 'Liesel Hartwell', aliases: [], isOriginal: true }
const nell: SpotlightCandidate = { id: 'n', name: 'Nell Brightwater', aliases: [], isOriginal: true }
const corvin: SpotlightCandidate = { id: 'g', name: 'Aurel Corvin', aliases: ['Corvin'], isOriginal: false }
const tobin: SpotlightCandidate = { id: 'y', name: 'Tobin Marsh', aliases: [], isOriginal: false }
const cast = [liesel, nell, corvin, tobin]
const filler = (n: number) => Array.from({ length: n }, (_, i) => `(Narrator)\nThe day goes on, scene ${i}.`)

describe('spotlight', () => {
  it('watches OCs and characters who were in the story, and suggests the longest away', () => {
    const story = ['(Aurel Corvin)\n"Yo."', '(Narrator)\nCorvin waves.', '(Tobin Marsh)\n"Hi."', ...filler(30)]
    const view = spotlightView(story, cast, {})
    // Tobin (one message) isn't watched; Liesel and Nell are OCs; Corvin was in two messages.
    expect(view.entries.map((e) => e.name).sort()).toEqual(['Aurel Corvin', 'Liesel Hartwell', 'Nell Brightwater'])
    expect(view.entries.find((e) => e.id === 'g')).toMatchObject({ lastSeen: 31, appearances: 2, due: true })
    // Only people who were in the story come back on their own; OCs never seen wait for "Bring in soon".
    expect(view.picks).toEqual(['g'])
    expect(spotlightView(story, cast, { soon: ['k'] }).note).toContain('Liesel Hartwell (OC, not in the story yet)')
    expect(view.note!.length).toBeLessThan(500)
    expect(view.others.map((o) => o.id)).toEqual(['y'])
  })

  it('takes turns, follows your choices, and stays quiet in short chats', () => {
    const story = ['(Liesel Hartwell)\n"Hi!"', '(Nell Brightwater)\n"Yo."', 'Corvin grins.', 'Corvin leaves.', ...filler(26)]
    let view = spotlightView(story, cast, {})
    expect(view.entries.find((e) => e.id === 'k')?.lastSeen).toBe(29)
    expect(view.picks).toEqual(['k', 'n'])
    view = spotlightView(story, cast, { skip: ['k'], soon: ['y'] })
    expect(view.picks).toEqual(['y', 'n'])
    expect(view.note).toContain('The user asked for them')
    expect(spotlightView(story, cast, { off: true }).note).toBeNull()
    expect(spotlightView(story, cast, { after: 50 }).picks).toEqual([])
    expect(spotlightView(filler(3), cast, {}).note).toBeNull()
  })

  it('words the note for one newcomer without "away" or "back"', () => {
    const view = spotlightView(filler(30), [liesel], { soon: ['k'] })
    expect(view.note).toContain('this character is not in the story yet: Liesel Hartwell (OC, not in the story yet)')
    expect(view.note).toContain('The user asked for them')
    expect(view.note).not.toMatch(/away|back|one of them/)
    expect(spotlightView(filler(30), [liesel], {}).note).toBeNull()
  })

  it('cleans saved choices', () => {
    expect(parseSpotlight('nonsense')).toEqual({})
    expect(parseSpotlight('{"after": 2, "keep": ["a", "a", 3], "off": "yes"}')).toEqual({ after: 5, keep: ['a'] })
  })
})

describe('spotlight in a chat', () => {
  let root: string
  let universes: UniverseManager
  let chat: ChatService
  let sent: CompletionRequest[]
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'worldkeeper-spotlight-'))
    universes = new UniverseManager(join(root, 'Universes'))
    const settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
    sent = []
    chat = new ChatService(universes, settings, async (req) => {
      sent.push(req)
      const text = '(Narrator)\nLiesel waves from the gate.'
      req.onText(text)
      return { text, finishReason: 'stop', stopped: false }
    })
    await settings.update({ ai: { model: 'm' } })
    const u = await universes.create({ name: 'fantasy', description: '' })
    await universes.open(u.id)
    const db = universes.requireOpenDatabase()
    db.prepare(`INSERT INTO characters (id, name, details) VALUES ('k', 'Liesel Hartwell', '{"original": true}')`).run()
    db.prepare(`INSERT INTO characters (id, name) VALUES ('g', 'Aurel Corvin')`).run()
  })
  afterEach(() => {
    universes.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('reads the OC tag, saves choices per chat, nudges the narrator and clears answered requests', async () => {
    expect(chat.spotlight.candidates().find((c) => c.id === 'k')?.isOriginal).toBe(true)
    expect(chat.spotlight.candidates().find((c) => c.id === 'g')?.isOriginal).toBe(false)
    const view = chat.repo.createConversation({ title: 'Day', userName: 'Sage', userPersona: '', openingScene: '(Narrator)\nMorning at school.' })
    let parent = view.messages[0].id
    for (let i = 0; i < 6; i++) parent = chat.repo.addMessage(view.id, parent, i % 2 ? 'assistant' : 'user', `Line ${i}`, null)
    chat.spotlight.setChoices(view.id, { after: 5, soon: ['g'] })
    const before = chat.spotlightFor(view.id)
    expect(before.picks).toEqual(['g']) // Liesel was never in the story: only Corvin, whom you asked for
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: parent }, () => {})
    // The note goes at the end, with the newest message, where local models follow it.
    const system = sent[0].messages[0].content
    expect(system).not.toContain('Spotlight:')
    const end = sent[0].messages.at(-1)!
    expect(end.role).toBe('user')
    expect(end.content).toContain('[Out of character, for your next reply. Spotlight:')
    expect(end.content).toContain('Aurel Corvin')
    // The reply named Liesel, not Corvin: Corvin's request stays.
    expect(chat.spotlight.choices(view.id).soon).toEqual(['g'])
  })
})

describe('chapter heading at the top of a reply', () => {
  it('removes "***" and "# Chapter 3: ..." lines, and nothing else', async () => {
    const { withoutChapterHeading } = await import('../src/main/chat/chatService')
    expect(withoutChapterHeading('***\n\n# Chapter 3: The Whispering Archives\n\n(Narrator)\nThe sun sets.')).toBe('(Narrator)\nThe sun sets.')
    expect(withoutChapterHeading('**Chapter Three: Dusk**\n(Narrator)\nHi.')).toBe('(Narrator)\nHi.')
    expect(withoutChapterHeading('Chapter 4 - Rain\n\n(Narrator)\nHi.')).toBe('(Narrator)\nHi.')
    for (const keep of ['(Narrator)\n***Wow.***', '*She smiles.*\n"Hi."', '(Narrator)\nChapter 3 of the book lies open.', '"Chapter one," she reads.'])
      expect(withoutChapterHeading(keep)).toBe(keep)
  })
})

describe('who is in the scene', () => {
  it('tells the narrator to keep characters where the story left them', async () => {
    const { buildNarratorPrompt, sceneCastRule } = await import('../src/main/chat/promptBuilder')
    const rule = sceneCastRule('Hana')
    expect(rule).toContain('anyone Hana leaves behind')
    expect(rule.length).toBeLessThan(330)
    const built = buildNarratorPrompt({
      universeName: 'U',
      universeDescription: '',
      narrator: { presetId: 'classic', genreIds: [], premise: '', setting: '', tone: '', rules: '', lore: '', style: '', defaultOpening: '', useMemories: false },
      userName: 'Hana',
      userPersona: '',
      memory: null,
      history: [{ role: 'user', content: 'hi' }],
      contextTokens: 8192,
      maxTokens: 512
    })
    expect(built.messages[0].content).toContain(rule)
  })
})
