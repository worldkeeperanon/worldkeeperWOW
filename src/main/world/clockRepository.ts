import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CalendarView, ChatClockView, ClockStepView, DayEntry } from '@shared/types'
import {
  advanceClock,
  cleanCalendar,
  dateOf,
  festivalsOn,
  formatClock,
  formatDate,
  laterToday,
  parseTimeOfDay,
  TIME_LABELS,
  upcomingFestivals,
  type CalendarConfig,
  type TimeOfDay
} from '@shared/calendar'
import { transaction } from '../chat/chatRepository'

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

export interface ClockRow {
  id: string
  conversation_id: string
  day: number
  time_of_day: string
  days_passed: number
  why: string
  changed_by: 'ai-approved' | 'user' | 'system'
  message_id: string | null
  message_at: string | null
  created_at: string
}

/** What you can do with the clock by hand (the clock window in a chat). */
export type ClockMove =
  | { kind: 'later' }
  | { kind: 'next-morning' }
  | { kind: 'skip'; days: number; timeOfDay?: string | null }
  | { kind: 'set'; day: number; timeOfDay: string }

/**
 * The world calendar and the clock of each chat (see migration 23 and shared/calendar.ts).
 *
 * The clock is never changed in place: every move adds a step, so the newest step
 * is "now". A chat with no steps yet is at the calendar's start date, in the morning.
 */
export class ClockRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  // ------------------------------------------------------------ calendar

  config(): CalendarConfig {
    const row = this.getDb().prepare('SELECT config FROM calendar WHERE id = 1').get() as { config: string } | undefined
    if (!row) return cleanCalendar(null)
    try {
      return cleanCalendar(JSON.parse(row.config) as Partial<CalendarConfig>)
    } catch {
      return cleanCalendar(null)
    }
  }

  saveConfig(input: Partial<CalendarConfig>): CalendarConfig {
    const config = { ...cleanCalendar(input), configured: true }
    this.getDb()
      .prepare(
        `INSERT INTO calendar (id, config) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET config = excluded.config, updated_at = ${NOW}`
      )
      .run(JSON.stringify(config))
    return config
  }

  // ------------------------------------------------------------ chat clocks

  latest(conversationId: string): ClockRow | undefined {
    return this.getDb()
      .prepare('SELECT * FROM chat_clock WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(conversationId) as unknown as ClockRow | undefined
  }

  /** A chat's date and time now. */
  now(conversationId: string): { day: number; timeOfDay: TimeOfDay; started: boolean } {
    const row = this.latest(conversationId)
    if (!row) return { day: this.config().startDay, timeOfDay: 'morning', started: false }
    return { day: row.day, timeOfDay: parseTimeOfDay(row.time_of_day) ?? 'morning', started: true }
  }

  /**
   * Saves a step. Must run inside a transaction. `messageId` is the message that
   * shows the time moving, when there is one; otherwise the chat's newest message
   * is used to place the step in the story.
   */
  addStep(
    conversationId: string,
    step: { day: number; timeOfDay: TimeOfDay; why: string; changedBy: ClockRow['changed_by']; messageId?: string | null }
  ): { id: string; before: string | null; after: string } {
    const db = this.getDb()
    const old = this.latest(conversationId)
    const prevDay = old ? old.day : this.config().startDay
    const at = step.messageId
      ? (db.prepare('SELECT id, created_at FROM messages WHERE id = ?').get(step.messageId) as { id: string; created_at: string } | undefined)
      : (db
          .prepare('SELECT id, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
          .get(conversationId) as { id: string; created_at: string } | undefined)
    const id = randomUUID()
    db.prepare(
      `INSERT INTO chat_clock (id, conversation_id, day, time_of_day, days_passed, why, changed_by, message_id, message_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      conversationId,
      Math.round(step.day),
      step.timeOfDay,
      Math.round(step.day) - prevDay,
      step.why.trim().slice(0, 2000),
      step.changedBy,
      step.messageId ?? null,
      at?.created_at ?? null
    )
    const snapshot = (rid: string) => JSON.stringify(db.prepare('SELECT * FROM chat_clock WHERE id = ?').get(rid))
    return { id, before: old ? snapshot(old.id) : null, after: snapshot(id) }
  }

  /** You move the clock yourself. Saved straight away, with "by you" as its source. */
  move(conversationId: string, move: ClockMove, why = ''): ChatClockView {
    const db = this.getDb()
    transaction(db, () => {
      if (!db.prepare('SELECT id FROM conversations WHERE id = ?').get(conversationId)) throw new Error('That chat no longer exists.')
      const now = this.now(conversationId)
      let next: { day: number; timeOfDay: TimeOfDay }
      let label: string
      switch (move.kind) {
        case 'later':
          next = laterToday(now)
          label = 'Later'
          break
        case 'next-morning':
          next = { day: now.day + 1, timeOfDay: 'morning' }
          label = 'Next morning'
          break
        case 'skip': {
          const days = Math.max(0, Math.min(3650, Math.round(Number(move.days) || 0)))
          next = advanceClock(now, { days, timeOfDay: parseTimeOfDay(move.timeOfDay ?? null) })
          label = days ? `Skipped ${days} day${days === 1 ? '' : 's'}` : 'Time moved'
          break
        }
        case 'set': {
          const day = Math.round(Number(move.day))
          if (!Number.isFinite(day)) throw new Error('Choose a date.')
          next = { day, timeOfDay: parseTimeOfDay(move.timeOfDay) ?? now.timeOfDay }
          label = 'Date set'
          break
        }
        default:
          throw new Error('Unknown clock change.')
      }
      if (now.started && next.day === now.day && next.timeOfDay === now.timeOfDay) throw new Error('Nothing was changed.')
      const step = this.addStep(conversationId, { ...next, why: why || label, changedBy: 'user' })
      db.prepare(
        `INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt)
         VALUES (?, 'chat_clock', ?, 'user', NULL, ?)`
      ).run(randomUUID(), step.id, `${label} by you`)
      db.prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES ('chat_clock', ?, ?, ?, ?, 'user')`
      ).run(step.id, step.before ? 'update' : 'create', step.before, step.after)
    })
    return this.view(conversationId)
  }

  /** The clock window: now, and every step before. */
  view(conversationId: string): ChatClockView {
    const db = this.getDb()
    const c = this.config()
    const now = this.now(conversationId)
    const rows = db
      .prepare('SELECT * FROM chat_clock WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200')
      .all(conversationId) as unknown as ClockRow[]
    const pending = db
      .prepare("SELECT COUNT(*) AS n FROM memory_proposals WHERE kind = 'time' AND status = 'pending' AND source_conversation_id = ?")
      .get(conversationId) as { n: number }
    return {
      conversationId,
      day: now.day,
      timeOfDay: now.timeOfDay,
      started: now.started,
      history: rows.map((r) => toStep(r)),
      pendingSuggestions: Number(pending.n),
      configured: c.configured,
      label: formatClock(c, now),
      season: dateOf(c, now.day).season,
      festivals: festivalsOn(c, now.day).map((f) => f.name)
    }
  }

  /** Deletes a chat's clock. Only while deleting the chat itself forever (withDeletesAllowed). */
  deleteForChat(conversationId: string): void {
    const db = this.getDb()
    db.prepare(
      "DELETE FROM source_refs WHERE record_table = 'chat_clock' AND record_id IN (SELECT id FROM chat_clock WHERE conversation_id = ?)"
    ).run(conversationId)
    db.prepare('DELETE FROM chat_clock WHERE conversation_id = ?').run(conversationId)
  }

  /**
   * The story day a moment in a chat falls on: the newest clock step written at or
   * before that moment (a message's time), or the calendar's start if there is none.
   */
  dayAt(conversationId: string, at: string | null): number {
    const db = this.getDb()
    const row = at
      ? (db
          .prepare(
            `SELECT day FROM chat_clock WHERE conversation_id = ? AND (message_at IS NULL OR message_at <= ?)
              ORDER BY COALESCE(message_at, created_at) DESC, rowid DESC LIMIT 1`
          )
          .get(conversationId, at) as { day: number } | undefined)
      : undefined
    return row ? row.day : this.config().startDay
  }

  // ------------------------------------------------------------ narrator + Calendar page

  /** The narrator's "date and time" lines for a chat. */
  promptSection(conversationId: string): string | null {
    const c = this.config()
    if (!c.configured) return null
    const now = this.now(conversationId)
    const date = formatDate(c, now.day)
    const season = dateOf(c, now.day).season
    const lines = [
      `Current date and time in the story: ${TIME_LABELS[now.timeOfDay].toLowerCase()}, ${date}${season ? ` (${season})` : ''}.`,
      'Keep light, weather, meals, crowds and what people are doing true to the time of day and season. Let time pass naturally; do not jump ahead unless the story does.'
    ]
    const today = festivalsOn(c, now.day)
    for (const f of today) lines.push(`Today is ${f.name}${f.days > 1 ? ' (a festival lasting several days)' : ''}.${f.about ? ` ${f.about}` : ''}`)
    for (const { festival, inDays } of upcomingFestivals(c, now.day, 14).slice(0, 3))
      lines.push(`Coming up: ${festival.name} in ${inDays} day${inDays === 1 ? '' : 's'}.${festival.about ? ` ${festival.about}` : ''}`)
    return lines.join('\n')
  }

  /** Everything the Calendar page shows. */
  calendarView(): CalendarView {
    const db = this.getDb()
    const config = this.config()
    const chats = (
      db
        .prepare(
          `SELECT id, title FROM conversations WHERE archived_at IS NULL
            ORDER BY COALESCE((SELECT MAX(created_at) FROM messages m WHERE m.conversation_id = conversations.id), created_at) DESC`
        )
        .all() as Array<{ id: string; title: string }>
    ).map((c) => ({ id: c.id, title: c.title, ...this.now(c.id) }))
    const days: Record<number, DayEntry[]> = {}
    const add = (day: number, entry: DayEntry) => (days[day] ??= []).push(entry)
    const titles = new Map(chats.map((c) => [c.id, c.title]))

    // Events saved from a chat, dated by that chat's clock at the event's message.
    const events = db
      .prepare(
        `SELECT e.id, e.title, e.description, e.conversation_id,
                (SELECT m.created_at FROM source_refs s JOIN messages m ON m.id = s.source_id
                  WHERE s.record_table = 'events' AND s.record_id = e.id AND s.source_type = 'message'
                  ORDER BY m.created_at LIMIT 1) AS at
           FROM events e
          WHERE e.status = 'canon' AND e.archived_at IS NULL AND e.conversation_id IS NOT NULL`
      )
      .all() as Array<{ id: string; title: string; description: string; conversation_id: string; at: string | null }>
    for (const e of events) {
      if (!titles.has(e.conversation_id)) continue
      add(this.dayAt(e.conversation_id, e.at), {
        kind: 'event',
        id: e.id,
        title: e.title,
        detail: e.description,
        conversationId: e.conversation_id,
        conversationTitle: titles.get(e.conversation_id) ?? null
      })
    }
    // Time skips (the day they landed on), so the page shows when days were jumped.
    const steps = db
      .prepare(`SELECT * FROM chat_clock ORDER BY created_at, rowid`)
      .all() as unknown as ClockRow[]
    for (const s of steps) {
      if (!titles.has(s.conversation_id) || s.days_passed <= 0) continue
      add(s.day, {
        kind: 'clock',
        id: s.id,
        title: `${s.days_passed} day${s.days_passed === 1 ? '' : 's'} passed`,
        detail: s.why,
        conversationId: s.conversation_id,
        conversationTitle: titles.get(s.conversation_id) ?? null
      })
    }
    // Rumours, on the day they started going round.
    const rumours = db
      .prepare(`SELECT id, headline, details, conversation_id, story_day FROM rumours WHERE story_day IS NOT NULL`)
      .all() as Array<{ id: string; headline: string; details: string; conversation_id: string | null; story_day: number }>
    for (const r of rumours) {
      if (r.conversation_id && !titles.has(r.conversation_id)) continue
      add(r.story_day, {
        kind: 'rumour',
        id: r.id,
        title: r.headline,
        detail: r.details,
        conversationId: r.conversation_id,
        conversationTitle: r.conversation_id ? (titles.get(r.conversation_id) ?? null) : null
      })
    }
    return { config, chats, days }
  }
}


function toStep(r: ClockRow): ClockStepView {
  return {
    id: r.id,
    day: r.day,
    timeOfDay: r.time_of_day,
    daysPassed: r.days_passed,
    why: r.why,
    changedBy: r.changed_by,
    createdAt: r.created_at
  }
}
