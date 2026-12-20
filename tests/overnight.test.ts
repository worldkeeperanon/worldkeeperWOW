import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { directorNoteText } from '../src/main/chat/promptBuilder'
import { parseChoices } from '../src/main/chat/choices'
import { cleanRecap } from '../src/main/chat/recap'
import { characterQuickLook } from '../src/main/chat/quickLook'
import { WorldEditor } from '../src/main/memory/worldEditor'
import { buildStoryBookHtml, buildStoryText } from '../src/main/export/storyBook'
import { safeFileName } from '../src/main/export/exportService'
import { breakLength } from '../src/shared/breaks'
import { cutUserLines, samplerFields, trimUnfinished, userStopSequences, DEFAULT_SAMPLERS } from '../src/shared/samplers'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let answers: Array<Partial<CompletionResult> & { text: string }>
let requests: CompletionRequest[]

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-overnight-'))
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

export function makeChat() {
  const view = chat.repo.createConversation({ title: 'Docks', userName: 'Sage', userPersona: '', openingScene: '(Narrator)\nThe docks are quiet.' })
  const first = view.messages[0].id
  const u = chat.repo.addMessage(view.id, first, 'user', 'I pull Mira out of the water.', null)
  const a = chat.repo.addMessage(view.id, u, 'assistant', '(Mira)\n"You came back for me."', null)
  return { id: view.id, first, u, a }
}

describe("director's note", () => {
  it('is saved per chat and can be cleared', () => {
    const c = makeChat()
    expect(chat.repo.getConversation(c.id).directorNote).toBe('')
    expect(chat.repo.setDirectorNote(c.id, '  Keep it a slow burn.  ').directorNote).toBe('Keep it a slow burn.')
    expect(chat.repo.setDirectorNote(c.id, '').directorNote).toBe('')
    expect(() => chat.repo.setDirectorNote(c.id, 'x'.repeat(5000))).toThrow(/at most/)
  })

  it('goes at the end of the prompt with your newest message, and never into the chat', async () => {
    const c = makeChat()
    chat.repo.setDirectorNote(c.id, 'It is raining.')
    const u2 = chat.repo.addMessage(c.id, c.a, 'user', 'I look around.', null)
    await chat.generate({ requestId: 'r1', conversationId: c.id, parentId: u2 }, () => {})
    const sent = requests[0].messages
    expect(sent.at(-1)).toEqual({ role: 'user', content: `I look around.\n\n${directorNoteText('It is raining.')}` })
    // Only one user turn at the end (Gemma's template refuses two in a row).
    expect(sent.at(-2)?.role).not.toBe('user')
    const saved = chat.repo.getConversation(c.id).messages
    expect(saved.some((m) => m.content.includes("Director's note"))).toBe(false)
  })

  it('shows in Prompt preview as its own part', async () => {
    const c = makeChat()
    chat.repo.setDirectorNote(c.id, 'More banter.')
    const p = await chat.previewPrompt(c.id)
    expect(p.parts.map((x) => x.label)).toContain("Director's note")
    // The chat ends with the narrator's reply, so the note comes as a user turn of its own.
    expect(p.messages.at(-1)).toMatchObject({ role: 'user', content: directorNoteText('More banter.') })
  })
})

describe("director's note and unnamed people", () => {
  it('treats people the note brings in without names like ones in your message', async () => {
    const editor = new WorldEditor(() => universes.requireOpenDatabase())
    for (const name of ['Tobin Marsh', 'Kestrel Ashdown', 'Nell Brightwater', 'Bramble', 'Quill Fenwick'])
      editor.add('character', { name, summary: 'Role: Student at the academy.' })
    const c = makeChat()
    chat.repo.setDirectorNote(c.id, 'Two students come down the corridor.')
    const u2 = chat.repo.addMessage(c.id, c.a, 'user', 'I look around.', null)
    const prepared = await chat.preparePrompt(c.id, u2)
    expect(prepared.prompt.messages.at(-1)?.content).toMatch(/Make it a surprise and take them from this list/)
  })
})

describe('reply style and the guard', () => {
  it('sends nothing extra with Server defaults, KoboldCpp names for a preset, and only top_p to other servers', () => {
    expect(samplerFields(DEFAULT_SAMPLERS, 'koboldcpp')).toEqual({})
    const kobold = samplerFields({ ...DEFAULT_SAMPLERS, preset: 'balanced' }, 'koboldcpp')
    expect(kobold).toMatchObject({ min_p: 0.05, rep_pen: 1.05, dry_multiplier: 0.8, top_k: 0 })
    expect(samplerFields({ ...DEFAULT_SAMPLERS, preset: 'balanced' }, 'openai-compatible')).toEqual({})
    expect(samplerFields({ ...DEFAULT_SAMPLERS, preset: 'focused' }, 'openai-compatible')).toEqual({ top_p: 0.95 })
    // Custom uses your own dials; DRY 0 leaves the DRY fields out.
    const custom = samplerFields({ ...DEFAULT_SAMPLERS, preset: 'custom', minP: 0.2, dryMultiplier: 0 }, 'koboldcpp')
    expect(custom.min_p).toBe(0.2)
    expect(custom).not.toHaveProperty('dry_multiplier')
  })

  it('cuts a block the AI wrote for you, but keeps everything else', () => {
    const reply = '(Narrator)\nThe gate creaks.\n\n(Mira)\n"Hurry."\n\n(Sage)\n"Coming!"\n\n(Narrator)\nThey run.'
    expect(cutUserLines(reply, 'Sage')).toBe('(Narrator)\nThe gate creaks.\n\n(Mira)\n"Hurry."')
    expect(cutUserLines('(Narrator)\nSage nods at Mira.', 'Sage')).toBe('(Narrator)\nSage nods at Mira.')
    expect(cutUserLines('(narrator)\nRain.\n(sage) [happy]\nHi', 'Sage')).toBe('(narrator)\nRain.')
    expect(userStopSequences('Sage')).toContain('\n(Sage)')
  })

  it('trims an unfinished sentence only when asked', () => {
    expect(trimUnfinished('She turns to the window and listens to the rain. The door opens and a tall')).toBe('She turns to the window and listens to the rain.')
    expect(trimUnfinished('All done here.')).toBe('All done here.')
    expect(trimUnfinished('Short and no end')).toBe('Short and no end')
  })

  it('stops story replies at your lines, sends the samplers, and saves the reply without your part', async () => {
    await settings.update({ ai: { sampler: { ...DEFAULT_SAMPLERS, preset: 'balanced' } } })
    const c = makeChat()
    const u2 = chat.repo.addMessage(c.id, c.a, 'user', 'I wave.', null)
    answers.push({ text: '(Mira)\n"Hi."\n\n(Sage)\n"Hello!"' })
    const view = await chat.generate({ requestId: 'r', conversationId: c.id, parentId: u2 }, () => {})
    expect(requests[0].stop).toContain('\n(Sage)')
    expect(requests[0].extra).toMatchObject({ min_p: 0.05 })
    expect(view.messages.at(-1)!.content).toBe('(Mira)\n"Hi."')
  })

  it('keeps the reply if cutting would leave nothing, and Impersonate has no stop at your name', async () => {
    const c = makeChat()
    const u2 = chat.repo.addMessage(c.id, c.a, 'user', 'I wave.', null)
    answers.push({ text: '(Sage)\n"Hello!"' })
    const view = await chat.generate({ requestId: 'r', conversationId: c.id, parentId: u2 }, () => {})
    expect(view.messages.at(-1)!.content).toBe('(Sage)\n"Hello!"')
    answers.push({ text: 'I smile.' })
    await chat.impersonate({ requestId: 'i', conversationId: c.id, hint: '' }, () => {})
    expect(requests.at(-1)!.stop).toBeUndefined()
  })

  it('rejects dials out of range', async () => {
    await expect(settings.update({ ai: { sampler: { ...DEFAULT_SAMPLERS, minP: 3 } } })).rejects.toThrow(/between/)
  })
})

describe('VN choices', () => {
  it('reads numbered and bulleted lists, skipping labels and duplicates', () => {
    const answer = '<think>hmm</think>Here you go:\n1. *I draw my blade.* "Back off."\n2) **Careful:** I step back slowly.\n- Sage: I laugh it off.\n3. I step back slowly.\n4. (Sage) "Who sent you?"\n5. Run.'
    expect(parseChoices(answer, 'Sage')).toEqual([
      '*I draw my blade.* "Back off."',
      'I step back slowly.',
      'I laugh it off.',
      '"Who sent you?"'
    ])
  })

  it('asks the AI with the story so far, saves nothing, and uses helper length', async () => {
    const c = makeChat()
    answers.push({ text: '1. I hug Mira.\n2. I scold her.\n3. I look for the culprit.' })
    const list = await chat.suggestChoices({ requestId: 'c', conversationId: c.id })
    expect(list).toHaveLength(3)
    expect(requests[0].messages.at(-1)!.content).toMatch(/suggest 4 different things Sage could do/)
    expect(requests[0].stop).toBeUndefined()
    expect(chat.repo.getConversation(c.id).messages).toHaveLength(3)
  })

  it('says so when the answer has no list', async () => {
    const c = makeChat()
    answers.push({ text: 'I cannot help with that.' })
    await expect(chat.suggestChoices({ requestId: 'c', conversationId: c.id })).rejects.toThrow(/list of choices/)
  })
})

describe('Previously on…', () => {
  it('writes a recap from the story, saves it with the chat, and never adds it to the story', async () => {
    const c = makeChat()
    expect(chat.savedRecap(c.id)).toBeNull()
    answers.push({ text: '<think>ok</think>**Previously on Docks**\nYou pulled Mira from the water.' })
    const recap = await chat.writeRecap({ requestId: 'r', conversationId: c.id })
    expect(recap?.text).toBe('You pulled Mira from the water.')
    expect(recap?.upToMessageId).toBe(c.a)
    expect(chat.savedRecap(c.id)?.text).toBe('You pulled Mira from the water.')
    expect(requests[0].messages.at(-1)!.content).toMatch(/Previously on/)
    expect(chat.repo.getConversation(c.id).messages).toHaveLength(3)
  })

  it('tidies answers and says how long the break was', () => {
    expect(cleanRecap('(Narrator)\n"You wait."')).toBe('You wait.')
    const now = Date.parse('2026-12-10T12:00:00Z')
    expect(breakLength('2026-12-10T03:00:00Z', now)).toBe('9 hours')
    expect(breakLength('2026-12-08T12:00:00Z', now)).toBe('2 days')
  })
})

describe('character quick-look', () => {
  it('finds a character by first name or alias, with their bond in this chat', () => {
    const c = makeChat()
    const db = universes.requireOpenDatabase()
    const editor = new WorldEditor(() => db)
    const id = editor.add('character', { name: 'Mira Vale', aliases: 'the net-mender', summary: 'Stubborn.' })
    chat.bonds.adjust(c.id, id, { trust: 3, affection: 1, respect: 0, feeling: 'grateful', why: 'saved her' })
    const look = characterQuickLook(db, c.id, 'Mira', () => 'wk-image://x')
    expect(look).toMatchObject({ name: 'Mira Vale', summary: 'Stubborn.', portraitUrl: 'wk-image://x', bond: { trust: 3, feeling: 'grateful' } })
    expect(characterQuickLook(db, c.id, 'The Net-Mender', () => null)?.characterId).toBe(id)
    expect(characterQuickLook(db, c.id, 'Nobody', () => null)).toBeNull()
  })
})

describe('story book export', () => {
  const input = () => ({
    universeName: 'Harbour',
    title: 'Docks <script>',
    userName: 'Sage',
    messages: [
      { id: 'm1', role: 'assistant' as const, content: '(Narrator)\nThe docks are quiet.', speakerName: null },
      { id: 'm2', role: 'user' as const, content: 'I wave. <b>hi</b>', speakerName: 'Sage' },
      { id: 'm3', role: 'assistant' as const, content: '(Mira) [happy]\n(She grins)\n"You came back."', speakerName: null }
    ],
    characters: [{ name: 'Mira Vale', aliases: [], portrait: { id: 'p1', mime: 'image/png', bytes: new Uint8Array([0, 0, 0]) } }],
    chapters: [{ number: 1, title: 'Reunion', summary: '', firstMessageId: 'm3' }],
    cgs: new Map([['m3', [{ image: { id: 'c1', mime: 'image/png', bytes: new Uint8Array([4, 16, 65]) }, description: 'Mira on the pier' }]]]),
    exportedAt: new Date('2026-12-08T12:00:00Z')
  })

  it('escapes everything from the chat, makes chapters from named bookmarks and places CGs', () => {
    const html = buildStoryBookHtml(input())
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<b>hi</b>')
    expect(html).toContain('Docks &lt;script&gt;')
    expect(html).toContain('<span>Chapter One</span>Reunion')
    expect(html.indexOf('Reunion')).toBeLessThan(html.indexOf('You came back'))
    expect(html.indexOf('You came back')).toBeLessThan(html.indexOf('Mira on the pier'))
    expect(html).toContain('data:image/png;base64,AAAA') // Mira's portrait beside her line
    expect(html).toContain('data:image/png;base64,BBBB')
    expect(html).not.toContain('[happy]')
  })

  it('writes plain text with labels and no expression tags', () => {
    const text = buildStoryText(input())
    expect(text).toContain('--- Chapter One: Reunion ---')
    expect(text).toContain('(Mira)\n(She grins)')
    expect(text).not.toContain('[happy]')
    expect(text).toContain('[Picture: Mira on the pier]')
  })

  it('makes file names Windows accepts', () => {
    expect(safeFileName('What? A <test>: part 1.')).toBe('What A test part 1')
    expect(safeFileName('   ')).toBe('Story')
  })
})

describe('Ctrl+K search', () => {
  it('matches every word, in any order', async () => {
    const { matches } = await import('../src/shared/paletteMatch')
    expect(matches('story thr', 'Story threads plot hooks')).toBe(true)
    expect(matches('hooks plot', 'Story threads plot hooks')).toBe(true)
    expect(matches('neon', 'Theme: Midnight')).toBe(false)
  })
})
