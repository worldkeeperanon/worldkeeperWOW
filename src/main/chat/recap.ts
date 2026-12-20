import { stripThinking } from '../memory/parseFacts'

/**
 * "Previously on…": a short recap of where the story stands, for when you come back
 * to a chat after a break. It is written from the story so far, saved with the chat
 * (so it can be shown again without asking the AI) and never becomes part of the
 * story or of what the narrator reads.
 */
export interface SavedRecap {
  text: string
  /** The newest message when it was written; a newer message makes it out of date. */
  upToMessageId: string
  at: string
}

export function recapInstruction(userName: string, chapter?: { number: number; title: string; ended: boolean }): string {
  // With chapters, the recap is about the chapter you are in (the app shows the
  // earlier chapters' summaries beside it). Right after a break, it is about the
  // chapter that just ended.
  const focus = chapter
    ? chapter.ended
      ? ` Chapter ${chapter.number}${chapter.title ? ` ("${chapter.title}")` : ''} has just ended: recap that chapter and how it ended.`
      : ` The story is in Chapter ${chapter.number}: recap mainly what has happened in this chapter so far.`
    : ''
  return [
    `[Out of character: do not continue the story. The user is coming back to this story after a break. Write a short "Previously on…" recap for them.${focus}`,
    `In 3 to 5 sentences, in the second person ("you" is ${userName}), remind them where they are, who is with them, what just happened and what is unresolved, ending on the moment the story stopped.`,
    'Use plain prose: no (Name) labels, no lists, no headings. Do not invent anything new.]'
  ].join(' ')
}

/** Tidies the AI's answer: no thinking, heading, labels or quotes around the whole thing. */
export function cleanRecap(answer: string): string {
  let text = stripThinking(answer).trim()
  text = text.replace(/^\s*(\*\*|#+\s*)?previously on[^\n]*\n+/i, '')
  text = text.replace(/^\s*\((?:narrator|recap)\)\s*\n/i, '')
  text = text.replace(/^["“](.*)["”]$/s, '$1')
  return text.trim()
}

export function parseSavedRecap(json: string): SavedRecap | null {
  if (!json) return null
  try {
    const r = JSON.parse(json) as Partial<SavedRecap>
    return typeof r.text === 'string' && typeof r.upToMessageId === 'string' && typeof r.at === 'string'
      ? { text: r.text, upToMessageId: r.upToMessageId, at: r.at }
      : null
  } catch {
    return null
  }
}
