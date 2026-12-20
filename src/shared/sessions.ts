// Session dividers: a dated line in the chat wherever you came back after a break,
// like "Tuesday 8 December, evening · 2 days later".

import { breakLength } from './breaks'

/** A quiet gap this long starts a new session. */
export const SESSION_GAP_HOURS = 3

export function partOfDay(hour: number): string {
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 17) return 'afternoon'
  if (hour >= 17 && hour < 22) return 'evening'
  return 'night'
}

/** "Tuesday 8 December, evening" (with the year when it isn't this year). */
export function sessionLabel(at: Date, now = new Date()): string {
  const day = at.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {})
  })
  return `${day.replace(',', '')}, ${partOfDay(at.getHours())}`
}

/**
 * Which messages start a session, with the divider text to show above them.
 * The first message always gets one; later ones only after a gap.
 */
export function sessionBreaks(messages: Array<{ id: string; createdAt: string }>, now = new Date()): Map<string, string> {
  const out = new Map<string, string>()
  let previous: number | null = null
  for (const m of messages) {
    const t = new Date(m.createdAt).getTime()
    if (Number.isNaN(t)) continue
    if (previous === null) out.set(m.id, sessionLabel(new Date(t), now))
    else if (t - previous >= SESSION_GAP_HOURS * 3_600_000)
      out.set(m.id, `${sessionLabel(new Date(t), now)} · ${breakLength(new Date(previous).toISOString(), t)} later`)
    previous = Math.max(previous ?? t, t)
  }
  return out
}
