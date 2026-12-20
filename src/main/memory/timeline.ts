import type { DatabaseSync } from 'node:sqlite'
import type { TimelineChange, TimelineEntry, TimelineEvent, TimelineSource, TimelineView } from '@shared/types'
import { transaction } from '../chat/chatRepository'
import { jsonText } from './memoryRepository'

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

type Row = Record<string, string | number | null>

/**
 * The Timeline: the story's events in order, with the world-state changes that
 * came with them, so you can see how the world got to where it is now.
 *
 * This only READS memory, apart from one thing: you can move an event earlier or
 * later. That changes nothing an event says, only its place in the story
 * (events.sort_order), and every move is written to record_history like any other change.
 *
 * Where a world-state change goes:
 *  - if it was saved with a starting event (valid_from_event_id), right after that event;
 *  - otherwise right after the event saved most recently before it, because that is
 *    what was happening in the story when the world changed. Moving that event
 *    moves its changes with it.
 * Changes saved before any event come first, under "From the start".
 */
export class Timeline {
  constructor(private readonly getDb: () => DatabaseSync) {}

  build(): TimelineView {
    const db = this.getDb()

    const names = new Map<string, string>()
    const gone = new Set<string>() // removed characters, places and groups
    for (const t of ['characters', 'locations', 'factions'])
      for (const r of db.prepare(`SELECT id, name, archived_at FROM ${t}`).all() as Row[]) {
        names.set(String(r.id), String(r.name))
        if (r.archived_at) gone.add(String(r.id))
      }
    const chatTitles = new Map<string, string>()
    for (const r of db.prepare('SELECT id, title FROM conversations').all() as Row[])
      chatTitles.set(String(r.id), String(r.title) || 'Untitled chat')

    // ---- events: every current version, removed ones included for now so that
    // changes linked to a removed event still land in the right place.
    const allEvents = db.prepare(`SELECT * FROM events ORDER BY sort_order, created_at`).all() as Row[]
    const byId = new Map(allEvents.map((r) => [String(r.id), r]))
    const canonOf = (id: string): Row | undefined => {
      let r = byId.get(id)
      const seen = new Set<string>()
      while (r && r.superseded_by_event_id && !seen.has(String(r.id))) {
        seen.add(String(r.id))
        r = byId.get(String(r.superseded_by_event_id))
      }
      return r
    }
    // The first version of each event, so an edit does not change when it "happened".
    const firstVersion = new Map<string, Row>()
    for (const r of allEvents) {
      const canon = canonOf(String(r.id))
      if (!canon) continue
      const key = String(canon.id)
      const known = firstVersion.get(key)
      if (!known || String(r.created_at) < String(known.created_at)) firstVersion.set(key, r)
    }
    const canonEvents = allEvents.filter((r) => r.status === 'canon')

    // ---- world-state changes, grouped into facts (chains of versions)
    const stateRows = db.prepare('SELECT * FROM world_state ORDER BY created_at').all() as Row[]
    const stateById = new Map(stateRows.map((r) => [String(r.id), r]))
    const previousOf = new Map<string, Row>()
    for (const r of stateRows) if (r.superseded_by_id) previousOf.set(String(r.superseded_by_id), r)
    const headOf = (r: Row): Row => {
      let cur = r
      const seen = new Set<string>()
      while (cur.superseded_by_id && !seen.has(String(cur.id))) {
        seen.add(String(cur.id))
        const next = stateById.get(String(cur.superseded_by_id))
        if (!next) break
        cur = next
      }
      return cur
    }

    // Place each change after an event (or at the start).
    const changesAfter = new Map<string | null, TimelineChange[]>()
    for (const r of stateRows) {
      const head = headOf(r)
      // A fact you removed is hidden with its whole history, like on World memory.
      if (head.archived_at || r.archived_at) continue
      if (r.subject_id && gone.has(String(r.subject_id))) continue
      const anchor = this.anchorFor(r, canonEvents, firstVersion, canonOf)
      const prev = previousOf.get(String(r.id))
      const sources = this.sources('world_state', String(r.id))
      const change: TimelineChange = {
        type: 'change',
        id: String(r.id),
        currentId: String(head.id),
        subject: r.subject_id ? (names.get(String(r.subject_id)) ?? '?') : 'The world',
        key: String(r.key),
        value: jsonText(String(r.value)),
        previous: prev ? jsonText(String(prev.value)) : null,
        isCurrent: !r.superseded_by_id,
        chatIds: unique(sources.map((s) => s.conversationId)),
        sources,
        createdAt: String(r.created_at),
        afterEventId: anchor
      }
      const list = changesAfter.get(anchor) ?? []
      list.push(change)
      changesAfter.set(anchor, list)
    }

    // ---- put it together in story order
    const entries: TimelineEntry[] = [...(changesAfter.get(null) ?? [])]
    for (const r of canonEvents) {
      const id = String(r.id)
      if (!r.archived_at) entries.push(this.eventEntry(r, names, firstVersion.get(id) ?? r))
      // Changes after a removed event still show, in the same place.
      entries.push(...(changesAfter.get(id) ?? []))
    }

    const used = new Set<string>()
    for (const e of entries) for (const c of e.chatIds) used.add(c)
    const chats = [...used]
      .filter((id) => chatTitles.has(id))
      .map((id) => ({ id, title: chatTitles.get(id)! }))
      .sort((a, b) => a.title.localeCompare(b.title))
    return { entries, chats }
  }

  /**
   * Moves an event one place earlier or later among the events you can see.
   * Only its position changes; record_history keeps a before/after copy.
   */
  moveEvent(id: string, direction: 'earlier' | 'later'): void {
    const db = this.getDb()
    transaction(db, () => {
      const list = db
        .prepare(`SELECT id, sort_order FROM events WHERE status = 'canon' AND archived_at IS NULL ORDER BY sort_order, created_at`)
        .all() as Array<{ id: string; sort_order: number | null }>
      const index = list.findIndex((e) => e.id === id)
      if (index === -1) throw new Error('That event no longer exists, or it was removed or replaced.')
      const target = direction === 'earlier' ? index - 1 : index + 1
      if (target < 0 || target >= list.length)
        throw new Error(direction === 'earlier' ? 'That event is already the first one.' : 'That event is already the last one.')

      // The new position sits between the two events it moves between.
      const lower = direction === 'earlier' ? list[target - 1]?.sort_order : list[target]?.sort_order
      const upper = direction === 'earlier' ? list[target]?.sort_order : list[target + 1]?.sort_order
      let value: number | null = null
      if (direction === 'earlier' && upper != null) value = lower == null ? (target === 0 ? upper - 1 : null) : (lower + upper) / 2
      if (direction === 'later' && lower != null) value = upper == null ? (target === list.length - 1 ? lower + 1 : null) : (lower + upper) / 2
      const fits = value !== null && (lower == null || value > lower) && (upper == null || value < upper)

      if (fits) {
        this.setOrder(id, value!)
        return
      }
      // Positions are missing or too close together: number them all again, in the new order.
      const order = list.map((e) => e.id)
      order.splice(index, 1)
      order.splice(target, 0, id)
      order.forEach((eventId, i) => {
        const current = list.find((e) => e.id === eventId)!.sort_order
        if (current !== i + 1) this.setOrder(eventId, i + 1)
      })
    })
  }

  // ---------------------------------------------------------------- helpers

  private setOrder(id: string, order: number): void {
    const db = this.getDb()
    const before = JSON.stringify(db.prepare('SELECT * FROM events WHERE id = ?').get(id))
    db.prepare('UPDATE events SET sort_order = ? WHERE id = ?').run(order, id)
    const after = JSON.stringify(db.prepare('SELECT * FROM events WHERE id = ?').get(id))
    db.prepare(
      `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by, changed_at)
       VALUES ('events', ?, 'update', ?, ?, 'user', ${NOW})`
    ).run(id, before, after)
  }

  /** The event a world-state change comes after, or null for "from the start". */
  private anchorFor(
    r: Row,
    canonEvents: Row[],
    firstVersion: Map<string, Row>,
    canonOf: (id: string) => Row | undefined
  ): string | null {
    if (r.valid_from_event_id) {
      const canon = canonOf(String(r.valid_from_event_id))
      if (canon && canon.status === 'canon') return String(canon.id)
    }
    // The event saved most recently before this change: what the story was doing
    // when the world changed. If that event is moved, the change moves with it.
    let anchor: string | null = null
    let anchorTime = ''
    for (const e of canonEvents) {
      const time = String((firstVersion.get(String(e.id)) ?? e).created_at)
      if (time <= String(r.created_at) && time >= anchorTime) {
        anchor = String(e.id)
        anchorTime = time
      }
    }
    return anchor
  }

  private eventEntry(r: Row, names: Map<string, string>, first: Row): TimelineEvent {
    const db = this.getDb()
    const id = String(r.id)
    const participants = (
      db.prepare('SELECT entity_id FROM event_participants WHERE event_id = ?').all(id) as Array<{ entity_id: string }>
    )
      .map((p) => names.get(p.entity_id))
      .filter((n): n is string => !!n)
    const sources = this.sources('events', id)
    return {
      type: 'event',
      id,
      title: String(r.title),
      description: String(r.description ?? ''),
      when: String(r.in_world_time ?? ''),
      place: r.location_id ? (names.get(String(r.location_id)) ?? null) : null,
      participants,
      chatIds: unique([r.conversation_id as string | null, ...sources.map((s) => s.conversationId)]),
      sources,
      edited: first.id !== r.id,
      createdAt: String(first.created_at)
    }
  }

  private sources(table: string, id: string): TimelineSource[] {
    return (
      this.getDb()
        .prepare(
          `SELECT s.excerpt, s.source_type, s.source_id, m.conversation_id, c.title, i.file_name
             FROM source_refs s
             LEFT JOIN messages m ON s.source_type = 'message' AND m.id = s.source_id
             LEFT JOIN conversations c ON c.id = m.conversation_id
             LEFT JOIN imports i ON s.source_type = 'import' AND i.id = s.source_id
            WHERE s.record_table = ? AND s.record_id = ? ORDER BY s.created_at`
        )
        .all(table, id) as Row[]
    ).map((s) => ({
      excerpt: String(s.excerpt ?? ''),
      messageId: s.source_type === 'message' ? (s.source_id as string | null) : null,
      conversationId: (s.conversation_id as string | null) ?? null,
      conversationTitle: (s.title as string | null) ?? null,
      importName: (s.file_name as string | null) ?? null,
      byYou: s.source_type === 'user'
    }))
  }
}

function unique(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((x): x is string => !!x))]
}
