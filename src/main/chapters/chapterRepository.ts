import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ChapterBreakView } from '@shared/types'
import type { ChapterBreak } from '@shared/chapters'

const TITLE_CHARS = 120
const SUMMARY_CHARS = 2000

/**
 * Chapter breaks (see migration 24). `visibleIds` is the version of the story on
 * screen, so the list is in story order and can say when a break is on another version.
 */
export class ChapterRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  forChat(conversationId: string, visibleIds: string[]): ChapterBreakView[] {
    const rows = this.getDb()
      .prepare(
        `SELECT c.id, c.conversation_id, c.message_id, c.title, c.summary, c.created_at, c.updated_at
           FROM chapters c JOIN messages m ON m.id = c.message_id
          WHERE c.conversation_id = ?
          ORDER BY m.created_at, c.created_at`
      )
      .all(conversationId) as Array<{
      id: string
      conversation_id: string
      message_id: string
      title: string
      summary: string
      created_at: string
      updated_at: string
    }>
    const order = new Map(visibleIds.map((id, i) => [id, i]))
    return rows
      .map((r) => ({
        id: r.id,
        conversationId: r.conversation_id,
        messageId: r.message_id,
        title: r.title,
        summary: r.summary,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        onScreen: order.has(r.message_id)
      }))
      .sort((a, b) => (order.get(a.messageId) ?? Infinity) - (order.get(b.messageId) ?? Infinity))
  }

  /** The breaks as the shared chapter helpers want them. */
  breaks(conversationId: string): ChapterBreak[] {
    return (
      this.getDb()
        .prepare('SELECT id, message_id, title, summary FROM chapters WHERE conversation_id = ?')
        .all(conversationId) as Array<{ id: string; message_id: string; title: string; summary: string }>
    ).map((r) => ({ id: r.id, messageId: r.message_id, title: r.title, summary: r.summary }))
  }

  /** Ends a chapter at a message. A message that already ends one keeps it (a title or summary given replaces the old one). */
  add(conversationId: string, messageId: string, title = '', summary = ''): string {
    const db = this.getDb()
    const message = db.prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ?').get(messageId, conversationId)
    if (!message) throw new Error('That message no longer exists.')
    const existing = db.prepare('SELECT id FROM chapters WHERE message_id = ?').get(messageId) as { id: string } | undefined
    if (existing) {
      this.update(existing.id, { title: title.trim() ? title : undefined, summary: summary.trim() ? summary : undefined })
      return existing.id
    }
    const id = randomUUID()
    db.prepare('INSERT INTO chapters (id, conversation_id, message_id, title, summary) VALUES (?, ?, ?, ?, ?)').run(
      id,
      conversationId,
      messageId,
      clean(title, TITLE_CHARS),
      clean(summary, SUMMARY_CHARS)
    )
    return id
  }

  update(id: string, changes: { title?: string; summary?: string }): void {
    const db = this.getDb()
    const row = db.prepare('SELECT title, summary FROM chapters WHERE id = ?').get(id) as { title: string; summary: string } | undefined
    if (!row) throw new Error('That chapter break no longer exists.')
    db.prepare("UPDATE chapters SET title = ?, summary = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(
      typeof changes.title === 'string' ? clean(changes.title, TITLE_CHARS) : row.title,
      typeof changes.summary === 'string' ? clean(changes.summary, SUMMARY_CHARS) : row.summary,
      id
    )
  }

  /** Joins a chapter with the next one (the break goes; the messages stay). */
  remove(id: string): void {
    this.getDb().prepare('DELETE FROM chapters WHERE id = ?').run(id)
  }
}

function clean(text: string, max: number): string {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, max)
}
