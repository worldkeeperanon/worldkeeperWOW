import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ContextSummaryView } from '@shared/types'

interface SummaryRow {
  id: string
  conversation_id: string
  cut_message_id: string
  previous_id: string | null
  kind: ContextSummaryView['kind']
  summary: string
  source_message_ids: string
  covered_messages: number
  model: string | null
  pending_proposals: number
  created_at: string
}

export interface NewSummary {
  conversationId: string
  cutMessageId: string
  previousId: string | null
  kind: ContextSummaryView['kind']
  summary: string
  sourceMessageIds: string[]
  coveredMessages: number
  model: string | null
  rawResponse: string | null
  pendingProposals: number
}

/**
 * Reading and saving "Story so far" summaries. Rows are only ever added (the
 * database refuses changes), so every version stays available.
 *
 * Like the other repositories it asks for the open universe's database each time,
 * so it can only ever see the universe that is open.
 */
export class ContextRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  /** Every summary of a chat, newest first. */
  list(conversationId: string): ContextSummaryView[] {
    const rows = this.getDb()
      .prepare('SELECT * FROM context_summaries WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(conversationId) as unknown as SummaryRow[]
    return rows.map(toView)
  }

  get(id: string): ContextSummaryView | null {
    const row = this.getDb().prepare('SELECT * FROM context_summaries WHERE id = ?').get(id) as SummaryRow | undefined
    return row ? toView(row) : null
  }

  /**
   * The summary that applies to a branch: the one whose cut message is furthest
   * along that branch (newest version if several share it). Summaries whose cut
   * message is not on the branch (another branch, or a deleted message) never apply.
   * `pathIds` is the branch, oldest message first.
   */
  activeFor(conversationId: string, pathIds: string[]): { summary: ContextSummaryView; cutIndex: number } | null {
    const position = new Map(pathIds.map((id, i) => [id, i]))
    let best: { summary: ContextSummaryView; cutIndex: number } | null = null
    // Oldest first, so a later version with the same cut replaces an earlier one.
    for (const s of this.list(conversationId).reverse()) {
      const index = position.get(s.cutMessageId)
      if (index === undefined) continue
      if (!best || index >= best.cutIndex) best = { summary: s, cutIndex: index }
    }
    return best
  }

  add(input: NewSummary): ContextSummaryView {
    const id = randomUUID()
    this.getDb()
      .prepare(
        `INSERT INTO context_summaries
           (id, conversation_id, cut_message_id, previous_id, kind, summary, source_message_ids,
            covered_messages, model, raw_response, pending_proposals)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.conversationId,
        input.cutMessageId,
        input.previousId,
        input.kind,
        input.summary,
        JSON.stringify(input.sourceMessageIds),
        input.coveredMessages,
        input.model,
        input.rawResponse,
        input.pendingProposals
      )
    return this.get(id)!
  }
}

function toView(row: SummaryRow): ContextSummaryView {
  let sources: string[] = []
  try {
    const parsed = JSON.parse(row.source_message_ids)
    if (Array.isArray(parsed)) sources = parsed.map(String)
  } catch {
    // An unreadable list is shown as empty rather than breaking the chat.
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    cutMessageId: row.cut_message_id,
    kind: row.kind,
    summary: row.summary,
    previousId: row.previous_id,
    sourceMessageIds: sources,
    coveredMessages: row.covered_messages,
    model: row.model,
    pendingProposals: row.pending_proposals,
    createdAt: row.created_at
  }
}
