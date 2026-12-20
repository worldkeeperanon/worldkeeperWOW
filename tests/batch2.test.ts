import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let answers: Array<Partial<CompletionResult> & { text: string }>
let requests: CompletionRequest[]

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-batch2-'))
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
import { autoDelay, revealStep } from '../src/shared/novelPlayback'

describe('VN playback', () => {
  it('maps text speed to characters per frame (5 = the old speed, 10 = instant)', () => {
    expect(revealStep(5)).toBe(3)
    expect(revealStep(1)).toBe(1)
    expect(revealStep(10)).toBeGreaterThan(10000)
    expect(revealStep(NaN)).toBe(3)
  })
  it('waits longer on longer pages and less at higher Auto speeds', () => {
    expect(autoDelay(300, 5)).toBeGreaterThan(autoDelay(50, 5))
    expect(autoDelay(200, 9)).toBeLessThan(autoDelay(200, 3))
    expect(autoDelay(0, 10)).toBeGreaterThanOrEqual(400)
  })
})

describe('versions picker', () => {
  it('lists every version of a reply with its text, oldest first', () => {
    const c = makeChat()
    const b = chat.repo.addMessage(c.id, c.u, 'assistant', '(Mira)\n"Took you long enough."', null)
    chat.repo.addMessage(c.id, b, 'user', 'I laugh.', null)
    const list = chat.repo.listVersions(c.id, c.a)
    expect(list.map((v) => v.content)).toEqual(['(Mira)\n"You came back for me."', '(Mira)\n"Took you long enough."'])
    expect(list.map((v) => v.index)).toEqual([1, 2])
    expect(list.map((v) => v.hasReplies)).toEqual([false, true])
  })
})

import { replyLengthInstruction, replyLengthTokens, nextReplyLength } from '../src/shared/replyLength'

describe('reply length', () => {
  it('cycles Normal → Short → Long and refuses unknown lengths', () => {
    expect(nextReplyLength('normal')).toBe('short')
    expect(nextReplyLength('short')).toBe('long')
    expect(nextReplyLength('long')).toBe('normal')
    const c = makeChat()
    expect(chat.repo.getConversation(c.id).replyLength).toBe('normal')
    expect(chat.repo.setReplyLength(c.id, 'long').replyLength).toBe('long')
    expect(() => chat.repo.setReplyLength(c.id, 'huge' as never)).toThrow()
  })

  it('gives short replies less room and long replies more, capped at half the context', () => {
    expect(replyLengthTokens('normal', 512, 8192)).toBe(512)
    expect(replyLengthTokens('short', 512, 8192)).toBeLessThan(512)
    expect(replyLengthTokens('long', 512, 8192)).toBe(896)
    expect(replyLengthTokens('long', 512, 1200)).toBe(600)
  })

  it('adds the line to story replies only, never to helper jobs', async () => {
    const c = makeChat()
    chat.repo.setReplyLength(c.id, 'short')
    const u2 = chat.repo.addMessage(c.id, c.a, 'user', 'I look around.', null)
    await chat.generate({ requestId: 'r1', conversationId: c.id, parentId: u2 }, () => {})
    const normalMax = settings.get().ai.maxTokens
    expect(requests[0].messages.at(-1)?.content).toContain(replyLengthInstruction('short')!)
    expect(requests[0].maxTokens).toBeLessThan(normalMax)

    answers.push({ text: '1. Run\n2. Hide\n3. Talk\n4. Wait' })
    await chat.suggestChoices({ requestId: 'r2', conversationId: c.id })
    expect(JSON.stringify(requests[1].messages)).not.toContain('keep this reply short')
  })

  it('shows in Prompt preview as its own part, and Normal adds nothing', async () => {
    const c = makeChat()
    expect((await chat.previewPrompt(c.id)).parts.map((p) => p.label)).not.toContain('Reply length')
    chat.repo.setReplyLength(c.id, 'long')
    const p = await chat.previewPrompt(c.id)
    expect(p.parts.map((x) => x.label)).toContain('Reply length')
  })
})

import { storyWeather, weatherIn } from '../src/shared/weather'

describe('VN weather', () => {
  it('reads the weather from the story text', () => {
    expect(weatherIn('Rain hammers the tin roof.')).toBe('rain')
    expect(weatherIn('Snowflakes catch in her hair.')).toBe('snow')
    expect(weatherIn('Cherry blossoms drift across the courtyard.')).toBe('petals')
    expect(weatherIn('Embers float up from the burning ruins.')).toBe('embers')
    expect(weatherIn('A thick fog rolls in off the bay.')).toBe('fog')
    expect(weatherIn('The rain finally stopped.')).toBe('none')
    expect(weatherIn('She drains her coffee. Her brain hurts.')).toBeNull()
    expect(weatherIn('Corvin grins and says nothing.')).toBeNull()
  })

  it('keeps the newest weather until the story mentions another, ignoring your lines', () => {
    const msgs = [
      { role: 'assistant', content: '(Narrator)\nIt starts to rain.' },
      { role: 'assistant', content: '(Mira)\n"Come inside."' },
      { role: 'user', content: 'I wish it would snow.' },
      { role: 'assistant', content: '(Narrator)\nThey wait by the window.' }
    ]
    expect(storyWeather(msgs)).toBe('rain')
    expect(storyWeather([...msgs, { role: 'assistant', content: 'The rain eases and the clouds part.' }])).toBe('none')
    expect(storyWeather([])).toBe('none')
  })
})

import { partOfDay, sessionBreaks, sessionLabel } from '../src/shared/sessions'

describe('session dividers', () => {
  it('names the day and the part of the day', () => {
    const now = new Date(2026, 11, 8, 12)
    expect(sessionLabel(new Date(2026, 11, 8, 19, 30), now)).toBe('Tuesday 8 December, evening')
    expect(sessionLabel(new Date(2025, 0, 3, 9), now)).toBe('Friday 3 January 2025, morning')
    expect(partOfDay(2)).toBe('night')
    expect(partOfDay(13)).toBe('afternoon')
  })

  it('puts a divider at the start and after each break of three hours or more', () => {
    const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
    const breaks = sessionBreaks(
      [
        { id: 'a', createdAt: at(6, 20) },
        { id: 'b', createdAt: at(6, 21, 30) },
        { id: 'c', createdAt: at(8, 19) },
        { id: 'd', createdAt: at(8, 19, 5) }
      ],
      new Date(2026, 11, 8, 20)
    )
    expect([...breaks.keys()]).toEqual(['a', 'c'])
    expect(breaks.get('a')).toBe('Sunday 6 December, evening')
    expect(breaks.get('c')).toBe('Tuesday 8 December, evening · 2 days later')
  })
})

import { speechText } from '../src/shared/speech'
import { menuSpec } from '../src/main/comfort/contextMenu'

describe('read aloud', () => {
  it('reads the story without labels, tags or markdown, naming a speaker when it changes', () => {
    const text = '(Narrator)\nRain *taps* the glass.\n\n(Mira) [worried]\n"You\'re late."\n\n(Mira)\n"Again."\n\n(The Narrator)\nShe sighs.'
    expect(speechText(text)).toBe('Rain taps the glass.\nMira: "You\'re late."\n"Again."\nShe sighs.')
    expect(speechText('Just **plain** text.', false)).toBe('Just plain text.')
  })
})

describe('right-click menu', () => {
  const flags = { canCut: true, canCopy: true, canPaste: true, canUndo: false, canRedo: false, canDelete: true, canSelectAll: true, canEditRichly: false }
  it('offers spelling suggestions and Add to dictionary for a misspelt word', () => {
    const spec = menuSpec({ isEditable: true, selectionText: '', misspelledWord: 'teh', dictionarySuggestions: ['the', 'ten'], editFlags: flags })
    expect(spec.map((i) => i.label ?? '-')).toEqual(['the', 'ten', 'Add "teh" to dictionary', '-', 'Cut', 'Copy', 'Paste', 'Select all'])
    expect(spec.find((i) => i.id === 'cut')?.enabled).toBe(false)
  })
  it('offers Copy and Read aloud for selected story text, and nothing on empty space', () => {
    const spec = menuSpec({ isEditable: false, selectionText: 'The tide turns.', misspelledWord: '', dictionarySuggestions: [], editFlags: flags })
    expect(spec.map((i) => i.id)).toEqual(['copy', 'sep-2', 'read-aloud'])
    expect(menuSpec({ isEditable: false, selectionText: '', misspelledWord: '', dictionarySuggestions: [], editFlags: flags })).toEqual([])
  })
})
