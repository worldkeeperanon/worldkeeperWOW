import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { RumourInput, RumourTruth, RumourView } from '@shared/types'
import { rumourKind, rumourTruth } from '@shared/memoryFields'
import { transaction, withDeletesAllowed } from '../chat/chatRepository'
import { ClockRepository } from './clockRepository'

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

interface RumourRow {
  id: string
  conversation_id: string | null
  kind: 'rumour' | 'news'
  headline: string
  details: string
  heard_at: string
  truth: RumourTruth
  status: 'active' | 'faded'
  story_day: number | null
  created_at: string
  updated_at: string
  title?: string | null
}

/**
 * The rumour board: gossip and news going round the world (see migration 23).
 * The AI only ever SUGGESTS rumours (Memory review, kind 'rumour'); this saves the
 * ones you keep, and the ones you write or change yourself.
 */
export class RumourRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  list(): RumourView[] {
    const rows = this.getDb()
      .prepare(
        `SELECT r.*, c.title FROM rumours r LEFT JOIN conversations c ON c.id = r.conversation_id
          WHERE r.conversation_id IS NULL OR c.archived_at IS NULL
          ORDER BY r.created_at DESC, r.rowid DESC`
      )
      .all() as unknown as RumourRow[]
    return rows.map(toView)
  }

  /**
   * Saves a rumour. Must run inside a transaction. The story day is the chat's date at
   * the message it came from (or now).
   */
  insert(input: RumourInput, messageId: string | null = null): { id: string; after: string } {
    const db = this.getDb()
    const clean = cleanInput(input)
    let storyDay: number | null = null
    if (clean.conversationId) {
      const clocks = new ClockRepository(this.getDb)
      if (clocks.config().configured) {
        const at = messageId
          ? ((db.prepare('SELECT created_at FROM messages WHERE id = ?').get(messageId) as { created_at: string } | undefined)?.created_at ?? null)
          : null
        storyDay = at ? clocks.dayAt(clean.conversationId, at) : clocks.now(clean.conversationId).day
      }
    }
    const id = randomUUID()
    db.prepare(
      `INSERT INTO rumours (id, conversation_id, kind, headline, details, heard_at, truth, story_day)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, clean.conversationId, clean.kind, clean.headline, clean.details, clean.heardAt, clean.truth, storyDay)
    return { id, after: this.snapshot(id) }
  }

  /** You add a rumour yourself. */
  add(input: RumourInput): RumourView {
    const db = this.getDb()
    return transaction(db, () => {
      if (input.conversationId && !db.prepare('SELECT id FROM conversations WHERE id = ?').get(input.conversationId))
        throw new Error('That chat no longer exists.')
      const { id, after } = this.insert(input)
      this.record(id, 'create', null, after, 'Added by you')
      return this.get(id)
    })
  }

  /** You change a rumour. The old text stays in its history. */
  update(id: string, input: RumourInput): RumourView {
    const db = this.getDb()
    return transaction(db, () => {
      const before = this.snapshot(this.require(id).id)
      const clean = cleanInput(input)
      db.prepare(
        `UPDATE rumours SET kind = ?, headline = ?, details = ?, heard_at = ?, truth = ?, updated_at = ${NOW} WHERE id = ?`
      ).run(clean.kind, clean.headline, clean.details, clean.heardAt, clean.truth, id)
      this.record(id, 'update', before, this.snapshot(id), 'Edited by you')
      return this.get(id)
    })
  }

  /** Faded rumours are no longer told to the narrator, but stay on the board's Faded list. */
  setStatus(id: string, status: 'active' | 'faded'): RumourView {
    const db = this.getDb()
    return transaction(db, () => {
      const row = this.require(id)
      if (row.status === status) return toView(row)
      const before = this.snapshot(id)
      db.prepare(`UPDATE rumours SET status = ?, updated_at = ${NOW} WHERE id = ?`).run(status, id)
      this.record(id, status === 'faded' ? 'archive' : 'restore', before, this.snapshot(id), status === 'faded' ? 'Faded by you' : 'Brought back by you')
      return this.get(id)
    })
  }

  /** Deletes a faded rumour forever, with its source links (its history stays, like other memories). */
  purge(id: string): void {
    const db = this.getDb()
    const row = this.require(id)
    if (row.status !== 'faded') throw new Error('Only faded rumours can be deleted forever.')
    withDeletesAllowed(db, () => {
      db.prepare("DELETE FROM source_refs WHERE record_table = 'rumours' AND record_id = ?").run(id)
      db.prepare('DELETE FROM rumours WHERE id = ?').run(id)
    })
  }

  /** Active rumours a chat's narrator knows: this chat's, and ones told everywhere. Newest first. */
  forPrompt(conversationId: string, limit = 8): RumourView[] {
    return (
      this.getDb()
        .prepare(
          `SELECT * FROM rumours WHERE status = 'active' AND (conversation_id = ? OR conversation_id IS NULL)
            ORDER BY created_at DESC, rowid DESC LIMIT ?`
        )
        .all(conversationId, limit) as unknown as RumourRow[]
    ).map(toView)
  }

  /** Deletes a chat's own rumours. Only while deleting the chat itself forever (withDeletesAllowed). */
  deleteForChat(conversationId: string): void {
    const db = this.getDb()
    db.prepare(
      "DELETE FROM source_refs WHERE record_table = 'rumours' AND record_id IN (SELECT id FROM rumours WHERE conversation_id = ?)"
    ).run(conversationId)
    db.prepare('DELETE FROM rumours WHERE conversation_id = ?').run(conversationId)
  }

  get(id: string): RumourView {
    const row = this.getDb()
      .prepare('SELECT r.*, c.title FROM rumours r LEFT JOIN conversations c ON c.id = r.conversation_id WHERE r.id = ?')
      .get(id) as unknown as RumourRow | undefined
    if (!row) throw new Error('That rumour no longer exists.')
    return toView(row)
  }

  private require(id: string): RumourRow {
    const row = this.getDb().prepare('SELECT * FROM rumours WHERE id = ?').get(id) as unknown as RumourRow | undefined
    if (!row) throw new Error('That rumour no longer exists.')
    return row
  }

  private snapshot(id: string): string {
    return JSON.stringify(this.getDb().prepare('SELECT * FROM rumours WHERE id = ?').get(id))
  }

  private record(id: string, change: 'create' | 'update' | 'archive' | 'restore', before: string | null, after: string, excerpt: string): void {
    const db = this.getDb()
    db.prepare(
      `INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt)
       VALUES (?, 'rumours', ?, 'user', NULL, ?)`
    ).run(randomUUID(), id, excerpt)
    db.prepare(
      `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
       VALUES ('rumours', ?, ?, ?, ?, 'user')`
    ).run(id, change, before, after)
  }
}

function cleanInput(input: RumourInput): RumourInput {
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const headline = text(input?.headline, 500)
  if (!headline) throw new Error('Write what people are saying first.')
  return {
    kind: rumourKind(input.kind),
    headline,
    details: text(input.details, 2000),
    heardAt: text(input.heardAt, 120),
    truth: rumourTruth(input.truth),
    conversationId: typeof input.conversationId === 'string' && input.conversationId ? input.conversationId : null
  }
}

function toView(r: RumourRow): RumourView {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    conversationTitle: r.title ?? null,
    kind: r.kind,
    headline: r.headline,
    details: r.details,
    heardAt: r.heard_at,
    truth: r.truth,
    status: r.status,
    storyDay: r.story_day,
    createdAt: r.created_at
  }
}

/** The narrator's "what people are saying" lines. */
export function rumourSection(rumours: RumourView[]): string | null {
  if (!rumours.length) return null
  const truth: Record<RumourTruth, string> = {
    true: 'true',
    exaggerated: 'partly true, exaggerated',
    false: 'false',
    unknown: 'nobody knows if it is true'
  }
  return [
    'What people in the world are saying right now (gossip and news, often about what has happened in the story). ' +
      'Characters may bring these up, believe them, argue about them or act on them when it fits the scene; do not force them in. ' +
      'The truth notes are for you only: characters do not know them.',
    ...rumours.map(
      (r) =>
        `- [${r.kind}] ${r.headline}${r.details ? ` ${r.details}` : ''}${r.heardAt ? ` (heard at: ${r.heardAt})` : ''} [truth: ${truth[r.truth]}]`
    )
  ].join('\n')
}
