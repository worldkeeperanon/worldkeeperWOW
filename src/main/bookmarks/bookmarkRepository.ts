import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { BookmarkView, MessageRole } from '@shared/types'
import { labelOf } from '@shared/narration'

/** How much of a message the bookmark list shows. */
const PREVIEW_CHARS = 160

/**
 * Bookmarks: big moments in a chat you can jump back to (see migration 19).
 * `visibleIds` is the branch on screen, so the list can say when a bookmark is on
 * another version of the story.
 */
export class BookmarkRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  forChat(conversationId: string, visibleIds: string[]): BookmarkView[] {
    const rows = this.getDb()
      .prepare(
        `SELECT b.id, b.conversation_id, b.message_id, b.label, b.created_at, m.role, m.content, m.created_at AS message_at
           FROM bookmarks b JOIN messages m ON m.id = b.message_id
          WHERE b.conversation_id = ?
          ORDER BY m.created_at, b.created_at`
      )
      .all(conversationId) as Array<{
      id: string
      conversation_id: string
      message_id: string
      label: string
      created_at: string
      role: MessageRole
      content: string
    }>
    // In story order: messages on screen in the order they appear, then the rest.
    const order = new Map(visibleIds.map((id, i) => [id, i]))
    return rows
      .map((r) => ({
        id: r.id,
        conversationId: r.conversation_id,
        messageId: r.message_id,
        label: r.label,
        createdAt: r.created_at,
        role: r.role,
        preview: preview(r.content),
        onScreen: order.has(r.message_id)
      }))
      .sort((a, b) => (order.get(a.messageId) ?? Infinity) - (order.get(b.messageId) ?? Infinity))
  }

  /** Bookmarks a message. A message that already has one keeps it (the label is updated if given). */
  add(conversationId: string, messageId: string, label = ''): string {
    const db = this.getDb()
    const message = db.prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ?').get(messageId, conversationId)
    if (!message) throw new Error('That message no longer exists.')
    const existing = db.prepare('SELECT id FROM bookmarks WHERE message_id = ?').get(messageId) as { id: string } | undefined
    if (existing) {
      if (label.trim()) this.setLabel(existing.id, label)
      return existing.id
    }
    const id = randomUUID()
    db.prepare('INSERT INTO bookmarks (id, conversation_id, message_id, label) VALUES (?, ?, ?, ?)').run(
      id,
      conversationId,
      messageId,
      label.trim().slice(0, 120)
    )
    return id
  }

  setLabel(id: string, label: string): void {
    const result = this.getDb().prepare('UPDATE bookmarks SET label = ? WHERE id = ?').run(label.trim().slice(0, 120), id)
    if (Number(result.changes) === 0) throw new Error('That bookmark no longer exists.')
  }

  remove(id: string): void {
    this.getDb().prepare('DELETE FROM bookmarks WHERE id = ?').run(id)
  }
}

/** The start of a message on one line, without (Name) labels. */
export function preview(content: string): string {
  const text = content
    .split('\n')
    .filter((line) => labelOf(line) === null)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS).trimEnd()}…` : text
}
