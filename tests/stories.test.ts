import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { WorldEditor } from '../src/main/memory/worldEditor'
import { interludeInstruction, interludeNote, parseInterlude } from '../src/main/chat/interludes'
import { cleanDiary, diaryInstruction } from '../src/main/chat/diaries'
import { joinNarratorTurns } from '../src/main/chat/promptBuilder'
import { buildRelationshipWeb } from '../src/main/memory/relationshipWeb'
import { bondMood, layoutWeb, mentionsName, moodOf } from '../src/shared/relationshipWeb'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let answers: Array<Partial<CompletionResult> & { text: string }>
let requests: CompletionRequest[]

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-stories-'))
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

describe('"Meanwhile..." interludes', () => {
  it('reads the where-and-when line as the title, even while it streams', () => {
    expect(parseInterlude('Meanwhile: The Hollow Crown, that night\n(Narrator)\nCandles gutter.')).toEqual({
      title: 'The Hollow Crown, that night',
      content: '(Narrator)\nCandles gutter.'
    })
    expect(parseInterlude('**Meanwhile — the old shrine**\n\n(Narrator)\nWind.').title).toBe('the old shrine')
    expect(parseInterlude('<think>plan</think>Meanwhile... At the docks\n(Narrator)\nX').title).toBe('At the docks')
    // Half a title line while streaming shows nothing yet; a finished answer keeps whatever came.
    expect(parseInterlude('Meanwhile: The Hol', false)).toEqual({ title: '', content: '' })
    expect(parseInterlude('Mean', false)).toEqual({ title: '', content: '' })
    expect(parseInterlude('(Narrator)\nNo title at all.', false).content).toBe('(Narrator)\nNo title at all.')
    // A sentence that starts with "Meanwhile" is part of the scene, not a title.
    expect(parseInterlude('Meanwhile, Mira paced the hall.\nShe waited.')).toEqual({
      title: '',
      content: 'Meanwhile, Mira paced the hall.\nShe waited.'
    })
  })

  it('asks for a scene without the player, about what you chose or what the narrator picks', () => {
    expect(interludeInstruction('Sage', 'the villains')).toContain('It is about: the villains.')
    expect(interludeInstruction('Sage', '')).toContain('Choose what it is about yourself')
    expect(interludeInstruction('Sage', '')).toContain('Sage must not appear in it')
  })

  it('is saved as a narrator message after the newest one, marked with its title and focus', async () => {
    const c = makeChat()
    answers.push({ text: 'Meanwhile: The harbour master\'s office, at dusk\n(Narrator)\nA letter burns.\n\n(Harbour Master)\n"She lives?"' })
    let streamed = ''
    const view = await chat.writeInterlude({ requestId: 'i1', conversationId: c.id, parentId: null, focus: 'the harbour master' }, (t) => (streamed = t))
    const saved = view.messages.at(-1)!
    expect(saved.parentId).toBe(c.a)
    expect(saved.role).toBe('assistant')
    expect(saved.content).toBe('(Narrator)\nA letter burns.\n\n(Harbour Master)\n"She lives?"')
    expect(saved.generation?.interlude).toEqual({ title: "The harbour master's office, at dusk", focus: 'the harbour master' })
    expect(streamed.startsWith('(Narrator)')).toBe(true)
    // The instruction went at the end, as a user turn after the narrator's reply.
    expect(requests[0].messages.at(-1)?.content).toContain('the harbour master')
    // An edited copy stays an interlude.
    const editedId = chat.repo.editMessage(c.id, saved.id, '(Narrator)\nThe letter burns slowly.')
    const edited = chat.repo.getConversation(c.id).messages.find((m) => m.id === editedId)!
    expect(edited.generation?.interlude?.title).toBe("The harbour master's office, at dusk")
  })

  it('tells the narrator later that you were not there, joined to the reply before it', async () => {
    const c = makeChat()
    answers.push({ text: 'Meanwhile: The tower\n(Narrator)\nThe witch smiles.' })
    const view = await chat.writeInterlude({ requestId: 'i1', conversationId: c.id, parentId: null, focus: '' }, () => {})
    const inter = view.messages.at(-1)!
    const u2 = chat.repo.addMessage(c.id, inter.id, 'user', 'I dry off.', null)
    await chat.generate({ requestId: 'r2', conversationId: c.id, parentId: u2 }, () => {})
    const sent = requests[1].messages
    const roles = sent.map((m) => m.role)
    // Never two AI turns in a row (Gemma's template refuses that).
    for (let i = 1; i < roles.length; i++) expect(roles[i] === 'assistant' && roles[i - 1] === 'assistant').toBe(false)
    const joined = sent.find((m) => m.content.includes('The witch smiles.'))!
    expect(joined.role).toBe('assistant')
    expect(joined.content).toContain('"You came back for me."')
    expect(joined.content).toContain(interludeNote('Sage', 'The tower'))
    expect(sent.at(-1)).toMatchObject({ role: 'user', content: 'I dry off.' })
  })

  it('refuses an empty answer and leaves the chat as it was', async () => {
    const c = makeChat()
    answers.push({ text: 'Meanwhile: Nowhere\n' })
    await expect(chat.writeInterlude({ requestId: 'i1', conversationId: c.id, parentId: null, focus: '' }, () => {})).rejects.toThrow(/empty/)
    expect(chat.repo.getConversation(c.id).messages.at(-1)!.id).toBe(c.a)
  })

  it('joins only narrator turns that follow each other', () => {
    expect(
      joinNarratorTurns([
        { role: 'user' as const, content: 'a' },
        { role: 'assistant' as const, content: 'b' },
        { role: 'assistant' as const, content: 'c' },
        { role: 'user' as const, content: 'd' }
      ])
    ).toEqual([
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b\n\nc' },
      { role: 'user', content: 'd' }
    ])
  })
})

describe('character diaries', () => {
  it('writes an entry in the character\'s voice, with their bond, and saves it with the chat', async () => {
    const c = makeChat()
    const db = universes.requireOpenDatabase()
    const editor = new WorldEditor(() => db)
    const mira = editor.add('character', { name: 'Mira Vale', aliases: '', summary: 'A stubborn net-mender.' })
    chat.bonds.adjust(c.id, mira, { trust: 4, affection: 2, respect: 1, feeling: 'owes her life', why: 'rescue' })
    answers.push({ text: '(Mira Vale)\n"Night of the storm\nShe came back for me. I hate that I needed her."' })
    const entry = await chat.writeDiary({ requestId: 'd1', conversationId: c.id, characterId: mira }, () => {})
    expect(entry).toMatchObject({ characterId: mira, characterName: 'Mira Vale', upToMessageId: c.a })
    expect(entry!.content).toBe('Night of the storm\nShe came back for me. I hate that I needed her.')
    const instruction = requests[0].messages.at(-1)!.content
    expect(instruction).toContain("Mira Vale's private diary entry")
    expect(instruction).toContain('trusts them')
    expect(instruction).toContain('owes her life')
    // Not part of the story.
    expect(chat.repo.getConversation(c.id).messages.some((m) => m.content.includes('I hate that I needed her'))).toBe(false)

    // A second entry is told how the last one began, so it does not repeat it.
    answers.push({ text: 'Morning\nThe bruises are fading.' })
    await chat.writeDiary({ requestId: 'd2', conversationId: c.id, characterId: mira }, () => {})
    expect(requests[1].messages.at(-1)!.content).toContain('last diary entry began: "Night of the storm')
    const list = chat.diaries.entries(c.id, mira)
    expect(list.map((e) => e.content.split('\n')[0])).toEqual(['Morning', 'Night of the storm'])

    chat.diaries.remove(c.id, list[0].id)
    expect(chat.diaries.entries(c.id, mira)).toHaveLength(1)
  })

  it('lists characters in the story first, never your personas, and drops a stopped entry', async () => {
    const c = makeChat()
    const db = universes.requireOpenDatabase()
    const editor = new WorldEditor(() => db)
    editor.add('character', { name: 'Aldo', aliases: '', summary: '' })
    const mira = editor.add('character', { name: 'Mira', aliases: '', summary: '' })
    db.prepare("INSERT INTO characters (id, name, is_persona) VALUES ('p1', 'Sage', 1)").run()
    const list = chat.diaries.characters(c.id, 'I pull Mira out of the water.', () => null)
    expect(list.map((x) => [x.name, x.inStory])).toEqual([
      ['Mira', true],
      ['Aldo', false]
    ])
    answers.push({ text: 'Half an ent', stopped: true })
    expect(await chat.writeDiary({ requestId: 'd1', conversationId: c.id, characterId: mira }, () => {})).toBeNull()
    expect(chat.diaries.entries(c.id, mira)).toHaveLength(0)
  })

  it('goes away when the chat is deleted forever', async () => {
    const c = makeChat()
    const db = universes.requireOpenDatabase()
    const mira = new WorldEditor(() => db).add('character', { name: 'Mira', aliases: '', summary: '' })
    chat.diaries.add(c.id, mira, c.a, 'Dear diary.')
    chat.repo.deleteConversation(c.id)
    chat.repo.purgeConversation(c.id)
    expect((db.prepare('SELECT COUNT(*) AS n FROM diary_entries').get() as { n: number }).n).toBe(0)
  })

  it('tidies labels and quotes, and builds the instruction without a bond', () => {
    expect(cleanDiary('<think>hm</think>(Diary)\n“Dear me.”', 'Mira')).toBe('Dear me.')
    const text = diaryInstruction({ name: 'Aldo', summary: '', bond: null, knows: ['the bridge is cursed'], userName: 'Sage', previous: null })
    expect(text).toContain('Things Aldo believes (they may be wrong): the bridge is cursed.')
    expect(text).not.toContain('How Aldo feels')
  })
})

describe('relationship web', () => {
  it('reads the mood of a link from its words', () => {
    expect(moodOf('sister of')).toBe('family')
    expect(moodOf('rival of')).toBe('rival')
    expect(moodOf('in love with')).toBe('love')
    expect(moodOf('sworn enemy of')).toBe('enemy')
    expect(moodOf('teacher of')).toBe('ally')
    expect(moodOf('member of')).toBe('ally')
    expect(moodOf('best friend of')).toBe('friend')
    expect(moodOf('knows', 'They used to be lovers.')).toBe('love')
    expect(moodOf('knows')).toBe('neutral')
    expect(bondMood({ trust: 2, affection: 8, respect: 0 })).toBe('love')
    expect(bondMood({ trust: -7, affection: 0, respect: 0 })).toBe('enemy')
    expect(bondMood({ trust: 4, affection: 1, respect: 0 })).toBe('friend')
    expect(bondMood({ trust: 0, affection: 0, respect: 0 })).toBe('neutral')
    expect(mentionsName('I pull Mira out', 'mira')).toBe(true)
    expect(mentionsName('Admiral', 'Mira')).toBe(false)
  })

  it('places the same world the same way every time, with linked dots closer together', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const links = [
      { from: 'a', to: 'b' },
      { from: 'c', to: 'd' }
    ]
    const one = layoutWeb(ids, links)
    expect(layoutWeb(ids, links)).toEqual(one)
    const at = new Map(one.map((p) => [p.id, p]))
    const dist = (x: string, y: string) => Math.hypot(at.get(x)!.x - at.get(y)!.x, at.get(x)!.y - at.get(y)!.y)
    expect(dist('a', 'b')).toBeLessThan(dist('a', 'e'))
    for (const p of one) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true)
    expect(layoutWeb([], [])).toEqual([])
  })

  it('collects characters, linked factions, relationships and the chosen chat\'s bonds', () => {
    const c = makeChat()
    const db = universes.requireOpenDatabase()
    const editor = new WorldEditor(() => db)
    const mira = editor.add('character', { name: 'Mira', aliases: '', summary: 'Net-mender.' })
    editor.add('character', { name: 'Aldo', aliases: '', summary: '' })
    editor.add('faction', { name: 'The Tidewardens', type: '', summary: '' })
    editor.add('faction', { name: 'Lonely Guild', type: '', summary: '' })
    editor.add('relationship', { from: 'Mira', relation: 'sister of', to: 'Aldo', description: '' })
    editor.add('relationship', { from: 'Aldo', relation: 'member of', to: 'The Tidewardens', description: '' })

    const plain = buildRelationshipWeb(db, null, (id) => (id === mira ? 'wk-image://m' : null))
    expect(plain.nodes.map((n) => n.name).sort()).toEqual(['Aldo', 'Mira', 'The Tidewardens'])
    expect(plain.links.map((l) => [l.label, l.mood])).toEqual([
      ['sister of', 'family'],
      ['member of', 'ally']
    ])
    expect(plain.nodes.find((n) => n.name === 'Mira')?.portraitUrl).toBe('wk-image://m')
    expect(plain.chats).toEqual([])

    chat.bonds.adjust(c.id, mira, { trust: 5, affection: 8, respect: 2, feeling: 'adores you', why: '' })
    const withBonds = buildRelationshipWeb(db, c.id, () => null)
    expect(withBonds.chats.map((x) => x.id)).toEqual([c.id])
    expect(withBonds.chatId).toBe(c.id)
    const you = withBonds.nodes.find((n) => n.kind === 'you')!
    expect(you.name).toBe('Sage')
    expect(withBonds.links.find((l) => l.bond)).toMatchObject({ from: mira, to: you.id, label: 'adores you', mood: 'love' })
    // An unknown chat shows no bonds.
    expect(buildRelationshipWeb(db, 'nope', () => null).chatId).toBeNull()
  })
})
