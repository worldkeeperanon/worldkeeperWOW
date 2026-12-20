import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { chapterStarts, chaptersOf, chapterLabel, chapterWord, startsNewChapter } from '../src/shared/chapters'
import { chapterScript, parseChapterSuggestion } from '../src/main/chapters/chapterWriter'
import { recapInstruction } from '../src/main/chat/recap'
import { bookChapters, readExportOptions } from '../src/main/export/exportService'
import { buildStoryBookHtml, buildStoryText, type BookInput } from '../src/main/export/storyBook'
import { buildStoryEpub } from '../src/main/export/epub'
import { crc32, makeZip } from '../src/main/export/zip'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let answers: Array<Partial<CompletionResult> & { text: string }>
let requests: CompletionRequest[]
const db = () => universes.requireOpenDatabase()

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-chapters-'))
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

/** A chat of 1 opening + 3 turns: o, u1, a1, u2, a2, u3, a3. */
function makeChat() {
  const view = chat.repo.createConversation({ title: 'Docks', userName: 'Sage', userPersona: '', openingScene: '(Narrator)\nThe docks are quiet.' })
  const o = view.messages[0].id
  const u1 = chat.repo.addMessage(view.id, o, 'user', 'I pull Mira out of the water.', null)
  const a1 = chat.repo.addMessage(view.id, u1, 'assistant', '(Mira)\n"You came back for me."', null)
  const u2 = chat.repo.addMessage(view.id, a1, 'user', 'We walk to the inn.', null)
  const a2 = chat.repo.addMessage(view.id, u2, 'assistant', '(Narrator)\nThe inn is warm.', null)
  const u3 = chat.repo.addMessage(view.id, a2, 'user', 'I sleep.', null)
  const a3 = chat.repo.addMessage(view.id, u3, 'assistant', '(Narrator)\nMorning comes.', null)
  return { id: view.id, o, u1, a1, u2, a2, u3, a3 }
}

const ids = (...list: string[]) => list.map((id) => ({ id }))

describe('chapter list (shared)', () => {
  it('splits the story at breaks; the newest chapter is still going', () => {
    const msgs = ids('a', 'b', 'c', 'd', 'e')
    const { chapters, nextNumber } = chaptersOf(msgs, [{ id: 'x', messageId: 'b', title: 'Start', summary: 'S' }])
    expect(chapters).toHaveLength(2)
    expect(chapters[0]).toMatchObject({ number: 1, title: 'Start', firstMessageId: 'a', lastMessageId: 'b', messageCount: 2, ended: true })
    expect(chapters[1]).toMatchObject({ number: 2, breakId: null, firstMessageId: 'c', lastMessageId: 'e', messageCount: 3, ended: false })
    expect(nextNumber).toBe(2)
  })

  it('a break on the last message means the next chapter has not started', () => {
    const { chapters, nextNumber } = chaptersOf(ids('a', 'b'), [{ id: 'x', messageId: 'b', title: '', summary: '' }])
    expect(chapters).toHaveLength(1)
    expect(nextNumber).toBe(2)
  })

  it('ignores breaks on other versions, and only adds headings when there are breaks', () => {
    expect(chaptersOf(ids('a', 'b'), [{ id: 'x', messageId: 'zzz', title: '', summary: '' }]).chapters).toHaveLength(1)
    expect(chapterStarts(ids('a', 'b'), []).size).toBe(0)
    const starts = chapterStarts(ids('a', 'b', 'c'), [{ id: 'x', messageId: 'a', title: 'One', summary: '' }])
    expect([...starts.keys()]).toEqual(['a', 'b'])
  })

  it('names chapters like a book', () => {
    expect(chapterWord(3)).toBe('Chapter Three')
    expect(chapterWord(42)).toBe('Chapter 42')
    expect(chapterLabel({ number: 2, title: ' The rooftop ' })).toBe('Chapter 2: The rooftop')
    expect(chapterLabel({ number: 2, title: '' })).toBe('Chapter 2')
  })

  it('knows when the next reply opens a new chapter', () => {
    const h = [
      { id: 'a', role: 'assistant' },
      { id: 'b', role: 'user' },
      { id: 'c', role: 'assistant' },
      { id: 'd', role: 'user' }
    ]
    const brk = (messageId: string) => [{ id: 'x', messageId, title: '', summary: '' }]
    expect(startsNewChapter(h, brk('c'))).toBe(2)
    expect(startsNewChapter(h, brk('a'))).toBeNull() // the narrator already wrote in chapter 2
    expect(startsNewChapter(h, brk('d'))).toBe(2) // your own message ended the chapter
    expect(startsNewChapter(h.slice(0, 3), brk('c'))).toBe(2) // Generate right after ending it
    expect(startsNewChapter(h, [])).toBeNull()
  })
})

describe('chapter breaks (database)', () => {
  it('adds, edits and removes breaks, one per message, in story order', () => {
    const c = makeChat()
    const id = chat.chapters.add(c.id, c.a2, '  The inn ', 'They rest.')
    chat.chapters.add(c.id, c.a1, 'Rescue')
    expect(chat.chapters.add(c.id, c.a2, 'The warm inn')).toBe(id)
    const list = chat.chapters.forChat(c.id, [c.o, c.u1, c.a1, c.u2, c.a2])
    expect(list.map((b) => b.title)).toEqual(['Rescue', 'The warm inn'])
    expect(list[1]).toMatchObject({ summary: 'They rest.', onScreen: true })
    chat.chapters.update(id, { summary: 'They sleep.' })
    expect(chat.chapters.forChat(c.id, []).find((b) => b.id === id)).toMatchObject({ title: 'The warm inn', summary: 'They sleep.', onScreen: false })
    chat.chapters.remove(id)
    expect(chat.chapters.forChat(c.id, [])).toHaveLength(1)
    expect(() => chat.chapters.add(c.id, 'nope')).toThrow(/no longer exists/)
    expect(() => chat.chapters.update('nope', {})).toThrow(/no longer exists/)
  })

  it('a break goes with its message, and with the chat when deleted forever', () => {
    const c = makeChat()
    chat.chapters.add(c.id, c.a3, 'Morning')
    chat.repo.deleteMessage(c.id, c.u3)
    expect(chat.chapters.breaks(c.id)).toHaveLength(0)
    chat.chapters.add(c.id, c.a1, 'Rescue')
    chat.repo.deleteConversation(c.id)
    chat.repo.purgeConversation(c.id)
    expect(Number((db().prepare('SELECT COUNT(*) AS n FROM chapters').get() as { n: number }).n)).toBe(0)
  })
})

describe('the narrator and chapters', () => {
  it('asks the narrator to open the new chapter once, and Prompt preview shows it', async () => {
    const c = makeChat()
    chat.chapters.add(c.id, c.a3, 'Night at the inn')
    const u4 = chat.repo.addMessage(c.id, c.a3, 'user', 'I go downstairs.', null)
    await chat.generate({ requestId: 'r1', conversationId: c.id, parentId: u4 }, () => {})
    expect(requests[0].messages.at(-1)!.content).toMatch(/opens Chapter 2/)
    const preview = await chat.previewPrompt(c.id)
    expect(preview.parts.some((p) => p.label === 'New chapter')).toBe(false) // the narrator already opened it
    // Helpers (choices, recap…) never get it.
    const v = chat.repo.getConversation(c.id)
    const u5 = chat.repo.addMessage(c.id, v.messages.at(-1)!.id, 'user', 'Breakfast.', null)
    chat.chapters.add(c.id, u5, 'Downstairs')
    const p2 = await chat.previewPrompt(c.id)
    expect(p2.parts.some((p) => p.label === 'New chapter')).toBe(true)
  })

  it('suggests a title and summary from the chapter only', async () => {
    const c = makeChat()
    chat.chapters.add(c.id, c.a1, 'Rescue')
    answers.push({ text: '<think>hmm</think>\n**TITLE:** "The Warm Inn"\nSUMMARY: Sage and Mira reach the inn.\nThey sleep.' })
    const s = await chat.suggestChapter({ requestId: 'r', conversationId: c.id, endMessageId: c.a3 })
    expect(s).toEqual({ title: 'The Warm Inn', summary: 'Sage and Mira reach the inn. They sleep.' })
    const sent = requests[0].messages.map((m) => m.content).join('\n')
    expect(sent).toContain('We walk to the inn.')
    expect(sent).not.toContain('You came back for me') // chapter 1 is left out
    expect(sent).toContain('CHAPTER 2')
  })

  it('the recap is about the chapter you are in', () => {
    expect(recapInstruction('Sage', { number: 3, title: '', ended: false })).toMatch(/in Chapter 3/)
    expect(recapInstruction('Sage', { number: 2, title: 'Inn', ended: true })).toMatch(/Chapter 2 \("Inn"\) has just ended/)
    expect(recapInstruction('Sage')).not.toMatch(/Chapter/)
  })
})

describe('chapter suggestions and scripts', () => {
  it('reads answers without labels and strips "Chapter 3:"', () => {
    expect(parseChapterSuggestion('Chapter 3: Into the Dark\nThey go down.')).toEqual({ title: 'Into the Dark', summary: 'They go down.' })
    expect(parseChapterSuggestion('Title - Ashes\nSummary - It burns.')).toEqual({ title: 'Ashes', summary: 'It burns.' })
    expect(parseChapterSuggestion('   ')).toBeNull()
  })

  it('keeps the start and end of a long chapter, and drops expression tags', () => {
    const lines = Array.from({ length: 200 }, (_, i) => ({ role: 'assistant', content: `(Mira) [happy]\nLine ${i} ${'x'.repeat(40)}`, speakerName: null }))
    const s = chapterScript(lines, 'Sage', 3000)
    expect(s.cut).toBe(true)
    expect(s.text.length).toBeLessThan(3100)
    expect(s.text).toContain('Line 0 ')
    expect(s.text).toContain('Line 199 ')
    expect(s.text).not.toContain('[happy]')
  })
})

describe('export with chapters', () => {
  const pic = (id: string) => ({ id, mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) })
  const input = (): BookInput => ({
    universeName: 'Harbour & Co',
    title: 'Docks <b>',
    userName: 'Sage',
    messages: [
      { id: 'm1', role: 'assistant', content: '(Narrator)\nThe docks are quiet.', speakerName: null },
      { id: 'm2', role: 'user', content: 'I wave.\nHi', speakerName: 'Sage' },
      { id: 'm3', role: 'assistant', content: '(Mira) [happy]\n"You came back."', speakerName: null },
      { id: 'm4', role: 'assistant', content: '(Narrator)\nNight falls.', speakerName: null }
    ],
    characters: [{ name: 'Mira Vale', aliases: [], portrait: pic('portrait-1') }],
    chapters: [
      { number: 1, title: 'Arrival', summary: 'Sage arrives.', firstMessageId: 'm1' },
      { number: 2, title: '', summary: '', firstMessageId: 'm3' }
    ],
    cgs: new Map([['m3', [{ image: pic('cg-1'), description: 'Mira on the pier' }]]]),
    summaries: true,
    exportedAt: new Date('2026-12-10T12:00:00Z')
  })

  it('uses chapter breaks, or named bookmarks for older chats', () => {
    const msgs = ids('a', 'b', 'c')
    expect(bookChapters(msgs, [{ id: 'x', messageId: 'a', title: 'One', summary: 's' }], [{ messageId: 'b', label: 'Ignored' }])).toEqual([
      { number: 1, title: 'One', summary: 's', firstMessageId: 'a' },
      { number: 2, title: '', summary: '', firstMessageId: 'b' }
    ])
    expect(bookChapters(msgs, [], [{ messageId: 'c', label: 'Late' }, { messageId: 'b', label: ' Mid ' }, { messageId: 'a', label: '' }])).toEqual([
      { number: 1, title: 'Mid', summary: '', firstMessageId: 'b' },
      { number: 2, title: 'Late', summary: '', firstMessageId: 'c' }
    ])
  })

  it('makes a contents list with summaries and chapter headings', () => {
    const html = buildStoryBookHtml(input())
    expect(html).toContain('<nav class="contents">')
    expect(html).toContain('href="#chapter-2"')
    expect(html).toContain('Sage arrives.')
    expect(html).toContain('<h2 class="chapter" id="chapter-1"><span>Chapter One</span>Arrival</h2>')
    expect(html).toContain('<h2 class="chapter" id="chapter-2"><span>Chapter Two</span></h2>')
    expect(html).not.toContain('<b>')
    const text = buildStoryText(input())
    expect(text).toContain('  1. Arrival\n     Sage arrives.')
    expect(text).toContain('--- Chapter Two ---')
  })

  it('checks export choices from the window', () => {
    expect(readExportOptions({ format: 'epub', chapter: 2 })).toEqual({ format: 'epub', pictures: true, summaries: false, chapter: 2 })
    expect(readExportOptions({ format: 'pdf', pictures: false, chapter: -1 })).toMatchObject({ pictures: false, chapter: null })
    expect(() => readExportOptions({ format: 'docx' })).toThrow(/Unknown/)
  })

  it('writes a ZIP that standard tools read', () => {
    const zip = makeZip([
      { name: 'mimetype', data: 'hello', store: true },
      { name: 'dir/a.txt', data: 'Hello world '.repeat(50) }
    ])
    const file = join(root, 't.zip')
    writeFileSync(file, zip)
    const out = execFileSync('python3', ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip());print(z.read("dir/a.txt").decode()[:11])', file]).toString().replace(/\r\n/g, '\n')
    expect(out).toBe('None\nHello world\n')
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })

  it('builds an ebook: mimetype first and stored, chapters as pages, pictures as files, valid XHTML', () => {
    const epub = buildStoryEpub(input())
    expect(epub.subarray(30, 38).toString()).toBe('mimetype')
    expect(epub.subarray(38, 58).toString()).toBe('application/epub+zip')
    const file = join(root, 'b.epub')
    writeFileSync(file, epub)
    const script = `
import sys, zipfile, xml.dom.minidom as m
z = zipfile.ZipFile(sys.argv[1])
names = z.namelist()
print(names[0], z.getinfo('mimetype').compress_type)
for n in names:
    if n.endswith(('.xhtml', '.opf', '.ncx', '.xml')):
        m.parseString(z.read(n))
print(sorted(n for n in names if n.startswith('OEBPS/part') or n.startswith('OEBPS/images')))
print('Chapter Two' in z.read('OEBPS/part-002.xhtml').decode(), 'images/cg-1.png' in z.read('OEBPS/part-002.xhtml').decode())
`
    const out = execFileSync('python3', ['-c', script, file]).toString().replace(/\r\n/g, '\n').trim().split('\n')
    expect(out[0]).toBe('mimetype 0')
    expect(out[1]).toBe("['OEBPS/images/cg-1.png', 'OEBPS/images/portrait-1.png', 'OEBPS/part-001.xhtml', 'OEBPS/part-002.xhtml']")
    expect(out[2]).toBe('True True')
  })
})
