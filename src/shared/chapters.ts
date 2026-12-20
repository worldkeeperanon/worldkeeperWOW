// Chapters (see migration 24): a chapter break is the LAST message of a chapter.
// This file turns the breaks on the version of the story you are reading into a
// list of chapters, for the chapter list, the chat's chapter headings, Previously
// on… and the story book. Used by both the app window and the main process.

export interface ChapterBreak {
  id: string
  messageId: string
  title: string
  summary: string
}

export interface Chapter {
  /** 1, 2, 3… in story order. */
  number: number
  /** The break that ends it; null for the newest chapter, which is still going. */
  breakId: string | null
  title: string
  summary: string
  firstMessageId: string
  lastMessageId: string
  messageCount: number
  ended: boolean
}

const NUMBER_WORDS = [
  'Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen', 'Twenty'
]
/** "Chapter One" up to twenty, then "Chapter 21", like a book. */
export function chapterWord(n: number): string {
  return `Chapter ${NUMBER_WORDS[n] ?? n}`
}

/** "Chapter 3: The rooftop", or just "Chapter 3". */
export function chapterLabel(chapter: Pick<Chapter, 'number' | 'title'>): string {
  return chapter.title.trim() ? `Chapter ${chapter.number}: ${chapter.title.trim()}` : `Chapter ${chapter.number}`
}

/**
 * The chapters of the story on screen. Breaks on other versions of the story are
 * left out. A break on the very last message ends the newest chapter; the next one
 * has no messages yet, so it is not listed (`nextNumber` says what it will be).
 * With no breaks at all, the whole story is one chapter that has not ended.
 */
export function chaptersOf(
  messages: Array<{ id: string }>,
  breaks: ChapterBreak[]
): { chapters: Chapter[]; nextNumber: number } {
  const byMessage = new Map(breaks.map((b) => [b.messageId, b]))
  const chapters: Chapter[] = []
  let start = 0
  for (let i = 0; i < messages.length; i++) {
    const brk = byMessage.get(messages[i].id)
    if (!brk) continue
    chapters.push({
      number: chapters.length + 1,
      breakId: brk.id,
      title: brk.title,
      summary: brk.summary,
      firstMessageId: messages[start].id,
      lastMessageId: messages[i].id,
      messageCount: i - start + 1,
      ended: true
    })
    start = i + 1
  }
  if (start < messages.length) {
    chapters.push({
      number: chapters.length + 1,
      breakId: null,
      title: '',
      summary: '',
      firstMessageId: messages[start].id,
      lastMessageId: messages[messages.length - 1].id,
      messageCount: messages.length - start,
      ended: false
    })
  }
  return { chapters, nextNumber: chapters.filter((c) => c.ended).length + 1 }
}

/** The chapter each message starts, by message id (only when the story has any breaks). */
export function chapterStarts(messages: Array<{ id: string }>, breaks: ChapterBreak[]): Map<string, Chapter> {
  const out = new Map<string, Chapter>()
  const onScreen = new Set(messages.map((m) => m.id))
  if (!breaks.some((b) => onScreen.has(b.messageId))) return out
  for (const c of chaptersOf(messages, breaks).chapters) out.set(c.firstMessageId, c)
  return out
}

/**
 * True when the story has just reached a new chapter: the last message on screen
 * before your newest message(s) ends a chapter, and nothing the narrator wrote has
 * come since. Then the narrator is told to open the new chapter.
 */
export function startsNewChapter(history: Array<{ id: string; role: string }>, breaks: ChapterBreak[]): number | null {
  if (!breaks.length || !history.length) return null
  const ends = new Set(breaks.map((b) => b.messageId))
  let i = history.length - 1
  while (i >= 0 && history[i].role === 'user' && !ends.has(history[i].id)) i--
  if (i < 0 || !ends.has(history[i].id)) return null
  let n = 0
  for (let k = 0; k <= i; k++) if (ends.has(history[k].id)) n++
  return n + 1
}
