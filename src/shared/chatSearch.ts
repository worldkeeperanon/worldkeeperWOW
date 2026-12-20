// Search inside one chat (the search panel in the chat header).
import { labelOf } from './narration'

/** How many search results are listed at most. */
export const MAX_RESULTS = 200

/** The fields search needs from a message. */
interface Searchable {
  id: string
  content: string
}

export interface SearchResult<M extends Searchable> {
  message: M
  /** Position in the chat (0 = first message). */
  index: number
  snippet: string
}

/**
 * Finds messages that contain every word of the query (any order, any case),
 * newest first, with a short piece of text around the first match.
 */
export function searchMessages<M extends Searchable>(messages: M[], query: string): SearchResult<M>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const out: SearchResult<M>[] = []
  for (let i = messages.length - 1; i >= 0 && out.length < MAX_RESULTS; i--) {
    const m = messages[i]
    const text = plainText(m.content)
    const lower = text.toLowerCase()
    if (!words.every((w) => lower.includes(w))) continue
    out.push({ message: m, index: i, snippet: snippetAround(text, lower.indexOf(words[0]), words[0].length) })
  }
  return out
}

/** Message text on one line, without (Name) labels. */
function plainText(content: string): string {
  return content
    .split('\n')
    .filter((line) => labelOf(line) === null)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function snippetAround(text: string, at: number, length: number): string {
  const start = Math.max(0, at - 60)
  const end = Math.min(text.length, at + length + 100)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`
}

