import { stripThinking } from '../memory/parseFacts'
import { labelOf } from '@shared/narration'
import type { ChapterSuggestion } from '@shared/types'

/**
 * Asks the AI for a chapter's title and summary. The AI reads only that chapter
 * (as a script), not the whole story prompt, so even a long chapter fits and the
 * summary is about this chapter and nothing else.
 */

export interface ChapterLine {
  role: string
  content: string
  speakerName: string | null
}

/** The chapter as a script the AI can read. Keeps the newest lines if it is too long. */
export function chapterScript(lines: ChapterLine[], userName: string, maxChars: number): { text: string; cut: boolean } {
  const parts = lines
    .filter((l) => l.content.trim())
    .map((l) => {
      if (l.role === 'user') return `(${l.speakerName || userName})\n${l.content.trim()}`
      // Expression tags like [angry] are for the app only.
      return l.content.replace(/^(\([^)\n]{1,60}\))\s*\[[^\]\n]{1,30}\]\s*$/gm, '$1').trim()
    })
  // Keep the start and the end: how the chapter opened and how it ended matter most.
  let text = parts.join('\n\n')
  if (text.length <= maxChars) return { text, cut: false }
  const head = Math.floor(maxChars * 0.35)
  const tail = maxChars - head
  text = `${text.slice(0, head).trimEnd()}\n\n[…the middle of the chapter is left out…]\n\n${text.slice(-tail).trimStart()}`
  return { text, cut: true }
}

export function chapterSystemPrompt(): string {
  return 'You are an editor helping an author organise their story into book chapters. You read a chapter and give it a title and a short summary. You never continue the story.'
}

export function chapterInstruction(userName: string, number: number, universeName: string): string {
  return [
    `Above is Chapter ${number} of a story set in "${universeName}". ${userName} is the main character (the reader's character).`,
    'Give this chapter:',
    '1. A short, evocative book-chapter title (2 to 6 words, no "Chapter" and no number, no quotes).',
    `2. A summary of what happens in it, in 2 to 4 sentences of plain past-tense prose, naming who was there and what changed. Call ${userName} by name.`,
    'Answer in exactly this form and nothing else:',
    'TITLE: <the title>',
    'SUMMARY: <the summary>'
  ].join('\n')
}

/** Reads "TITLE: … SUMMARY: …" leniently (thinking, bold, quotes and headings removed). */
export function parseChapterSuggestion(answer: string): ChapterSuggestion | null {
  const text = stripThinking(answer)
    .replace(/\*\*/g, '')
    .replace(/^#+\s*/gm, '')
    .trim()
  const title = /^\s*title\s*[:：-]\s*(.+)$/im.exec(text)?.[1] ?? ''
  const summaryMatch = /^\s*summary\s*[:：-]\s*([\s\S]+)$/im.exec(text)
  let summary = summaryMatch?.[1] ?? ''
  // Anything after the summary that looks like another heading is not part of it.
  summary = summary.split(/\n\s*\n\s*[A-Z][A-Za-z ]{2,20}:/)[0]
  const tidy = (s: string) =>
    s
      .trim()
      .replace(/^["“'‘](.*)["”'’]$/s, '$1')
      .replace(/^chapter\s+\d+\s*[:.\-–—]\s*/i, '')
      .trim()
  let t = tidy(title).split('\n')[0].slice(0, 120)
  let s = tidy(summary).replace(/\s*\n\s*/g, ' ').slice(0, 2000)
  if (!t && !s) {
    // No labels at all: first line is the title, the rest the summary.
    const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && labelOf(l) === null)
    if (!lines.length) return null
    t = tidy(lines[0]).slice(0, 120)
    s = tidy(lines.slice(1).join(' ')).slice(0, 2000)
  }
  return { title: t, summary: s }
}
