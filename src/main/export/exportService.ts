import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ConversationView, StoryExportOptions } from '@shared/types'
import { chaptersOf, chapterLabel, type ChapterBreak } from '@shared/chapters'
import { buildStoryBookHtml, buildStoryText, type BookChapter, type BookCharacter, type BookImage, type BookInput } from './storyBook'
import { buildStoryEpub } from './epub'

export interface ExportSources {
  getDb: () => DatabaseSync
  getFolder: () => string
  universeName: () => Promise<string>
  conversation: (id: string) => ConversationView
  chapters: (conversationId: string) => ChapterBreak[]
  bookmarks: (conversationId: string, visibleIds: string[]) => Array<{ messageId: string; label: string }>
  cgs: () => Array<{ id: string; conversationId: string | null; messageId: string | null; description: string }>
  cgFile: (id: string) => string | null
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }

/** A picture file for the book. Null if it can't be read. */
async function loadImage(id: string, file: string | null): Promise<BookImage | null> {
  if (!file) return null
  const mime = MIME[extname(file).toLowerCase()]
  if (!mime) return null
  try {
    return { id, mime, bytes: await readFile(file) }
  } catch {
    return null
  }
}

/**
 * The chapters for the book: your chapter breaks, or (for chats from before chapters
 * existed) your named bookmarks, each starting a chapter like before.
 */
export function bookChapters(
  messages: Array<{ id: string }>,
  breaks: ChapterBreak[],
  bookmarks: Array<{ messageId: string; label: string }>
): BookChapter[] {
  const onScreen = new Set(messages.map((m) => m.id))
  if (breaks.some((b) => onScreen.has(b.messageId))) {
    return chaptersOf(messages, breaks).chapters.map((c) => ({
      number: c.number,
      title: c.title,
      summary: c.summary,
      firstMessageId: c.firstMessageId
    }))
  }
  const named = bookmarks.filter((b) => b.label.trim() && onScreen.has(b.messageId))
  const order = new Map(messages.map((m, i) => [m.id, i]))
  named.sort((a, b) => order.get(a.messageId)! - order.get(b.messageId)!)
  return named.map((b, i) => ({ number: i + 1, title: b.label.trim(), summary: '', firstMessageId: b.messageId }))
}

/** Collects the chat, cast, chapters and CGs. Reads only. */
export async function collectStory(src: ExportSources, conversationId: string, options: StoryExportOptions): Promise<BookInput> {
  const view = src.conversation(conversationId)
  let messages = view.messages.filter((m) => m.content.trim())
  const wantPictures = options.pictures && options.format !== 'text'
  let chapters = bookChapters(
    messages,
    src.chapters(conversationId),
    src.bookmarks(conversationId, messages.map((m) => m.id))
  )
  let subtitle: string | undefined
  if (options.chapter !== null) {
    const index = chapters.findIndex((c) => c.number === options.chapter)
    if (index < 0) throw new Error('That chapter is not in the story on screen.')
    const from = messages.findIndex((m) => m.id === chapters[index].firstMessageId)
    const next = chapters[index + 1]
    const to = next ? messages.findIndex((m) => m.id === next.firstMessageId) : messages.length
    messages = messages.slice(from, to)
    subtitle = chapterLabel(chapters[index])
    chapters = [chapters[index]]
  }

  const db = src.getDb()
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.aliases, i.file FROM characters c
       LEFT JOIN images i ON i.id = c.portrait_image_id AND i.deleted_at IS NULL
       WHERE c.archived_at IS NULL`
    )
    .all() as Array<{ id: string; name: string; aliases: string; file: string | null }>
  const imagesFolder = join(src.getFolder(), 'images')
  const characters: BookCharacter[] = []
  let n = 0
  for (const r of rows) {
    let aliases: string[] = []
    try {
      const list = JSON.parse(r.aliases)
      if (Array.isArray(list)) aliases = list.filter((a): a is string => typeof a === 'string')
    } catch {
      /* no aliases */
    }
    const portrait = wantPictures && r.file ? await loadImage(`portrait-${++n}`, join(imagesFolder, r.file)) : null
    characters.push({ name: r.name, aliases, portrait })
  }
  const onBranch = new Set(messages.map((m) => m.id))
  const cgs = new Map<string, Array<{ image: BookImage | null; description: string }>>()
  let k = 0
  for (const cg of src.cgs()) {
    if (cg.conversationId !== conversationId || !cg.messageId || !onBranch.has(cg.messageId)) continue
    const image = wantPictures ? await loadImage(`cg-${++k}`, src.cgFile(cg.id)) : null
    if (options.format !== 'text' && !image) continue
    const list = cgs.get(cg.messageId) ?? []
    list.unshift({ image, description: cg.description })
    cgs.set(cg.messageId, list)
  }
  return {
    universeName: await src.universeName(),
    title: view.title,
    subtitle,
    userName: view.userName,
    messages: messages.map((m) => ({ id: m.id, role: m.role as 'user' | 'assistant' | 'system', content: m.content, speakerName: m.speakerName })),
    characters,
    chapters,
    cgs,
    summaries: options.summaries,
    exportedAt: new Date()
  }
}

/**
 * Builds the export. HTML and text come back as text, EPUB as bytes. The PDF is the
 * HTML book, printed by the app (see printToPdf in ipc.ts), so this returns its HTML.
 */
export async function buildStoryExport(src: ExportSources, conversationId: string, options: StoryExportOptions): Promise<string | Buffer> {
  const input = await collectStory(src, conversationId, options)
  if (options.format === 'epub') return buildStoryEpub(input)
  if (options.format === 'text') return buildStoryText(input)
  return buildStoryBookHtml(input)
}

/** A file name from the chat title that Windows accepts. */
export function safeFileName(title: string): string {
  const clean = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '')
  return (clean || 'Story').slice(0, 80)
}

/** Checks the export choices that come from the app window. */
export function readExportOptions(raw: unknown): StoryExportOptions {
  const o = (raw ?? {}) as Partial<StoryExportOptions>
  const format = o.format
  if (format !== 'html' && format !== 'pdf' && format !== 'epub' && format !== 'text') throw new Error('Unknown export format.')
  const chapter = typeof o.chapter === 'number' && Number.isInteger(o.chapter) && o.chapter > 0 ? o.chapter : null
  return { format, pictures: o.pictures !== false, summaries: o.summaries === true, chapter }
}
