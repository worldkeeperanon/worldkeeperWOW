import type { MemoryRecordView, PickedMemoryInfo } from '@shared/types'
import { mentions } from './memoryPicker'

// Open story threads for the narrator.
//
// Saved memories are picked by the scene, so a mystery nobody has mentioned for a
// while would never be sent, and the narrator would forget it. Open threads are
// different: they are sent on every reply (as many as fit, up to MAX_THREADS), so the
// narrator can bring them back and the story feels planned.
//
// Each thread gets a hint the narrator can use:
//   * "someone involved is here": a character, place or group it involves is named
//     in the recent messages, so this is a natural moment for it.
//   * "quiet for a while": nothing in the recent messages touches it, so it is a good
//     one to bring back (gently) before it is forgotten.

/** At most this many open threads are sent. */
export const MAX_THREADS = 12

/** Words that don't say what a thread is about. */
const STOP = new Set(
  'the and for with from that this what who whom whose why how when where will would could should have has had been being into onto over under about after before their there they them his her hers its our your you are was were not but did does sent find found make made keep kept'.split(
    ' '
  )
)

/** The words of a thread's title that say what it is about. */
export function titleWords(title: string): string[] {
  return [...new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u))].filter((w) => w.length >= 4 && !STOP.has(w))
}

export interface ThreadHint {
  record: MemoryRecordView
  /** A character, place or group it involves is named in the recent messages. */
  inScene: boolean
  /** Nothing in the recent messages touches it, and the story is long enough to tell. */
  quiet: boolean
}

/**
 * Works out the hints for each open thread. `recent` is the text of the last few
 * messages. With fewer than `window` messages in the story, nothing counts as quiet.
 */
export function threadHints(threads: MemoryRecordView[], recent: string, messageCount: number, window: number): ThreadHint[] {
  return threads
    .filter((t) => t.kind === 'thread' && t.thread?.status !== 'resolved')
    .map((record) => {
      const words = titleWords(record.title)
      const hits = words.filter((w) => mentions(recent, [w])).length
      const touched = words.length > 0 && hits >= Math.min(2, words.length)
      return {
        record,
        inScene: mentions(recent, record.related ?? []),
        quiet: messageCount > window && !touched
      }
    })
}

/** One open thread as one line for the narrator. */
export function threadLine(h: ThreadHint): string {
  const r = h.record
  const type = r.thread?.type ? r.thread.type[0].toUpperCase() + r.thread.type.slice(1) : 'Thread'
  const involves = r.related?.length ? ` (involves ${r.related.join(', ')})` : ''
  const hint = [h.inScene ? 'someone involved is here' : null, h.quiet ? 'quiet for a while, a good one to bring back' : null]
    .filter(Boolean)
    .join('; ')
  return `- [${type}] ${r.title}${involves}${r.body ? `: ${r.body}` : ''}${hint ? ` [${hint}]` : ''}`.replace(/\s+/g, ' ').trim()
}

export const THREADS_HEADER =
  'Open story threads (loose ends this story has set up: mysteries, promises, goals, threats, secrets). ' +
  'Keep them alive. When it fits naturally, weave one back in: a clue, a reminder, a consequence, ' +
  'or a character bringing it up. Threads marked "quiet for a while" are good ones to bring back; ' +
  'threads marked "someone involved is here" fit this scene. Never force more than one into a reply, ' +
  "don't resolve a thread unless the story has truly earned it, and never list them or call them threads:"

/**
 * The "Open story threads" part of the narrator's instructions, or null when there
 * are none. Threads that fit the scene come first, then quiet ones, then the rest
 * (most recently changed first), as many as fit in `budget` tokens.
 */
export function threadSection(
  threads: MemoryRecordView[],
  recent: string,
  messageCount: number,
  window: number,
  budget: number,
  cost: (text: string) => number
): { text: string; picks: PickedMemoryInfo[]; dropped: number } | null {
  const hints = threadHints(threads, recent, messageCount, window)
  if (hints.length === 0) return null
  const rank = (h: ThreadHint) => (h.inScene ? 0 : h.quiet ? 1 : 2)
  const ordered = hints.map((h, i) => ({ h, i })).sort((a, b) => rank(a.h) - rank(b.h) || a.i - b.i)
  const lines: string[] = []
  const picks: PickedMemoryInfo[] = []
  let left = budget - cost(THREADS_HEADER)
  let dropped = 0
  for (const { h } of ordered) {
    const line = threadLine(h)
    const c = cost(line)
    if (lines.length >= MAX_THREADS || c > left) {
      dropped++
      continue
    }
    left -= c
    lines.push(line)
    picks.push({ id: h.record.id, kind: 'thread', title: h.record.title, why: 'thread' })
  }
  if (lines.length === 0) return null
  return { text: `${THREADS_HEADER}\n${lines.join('\n')}`, picks, dropped }
}
