import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { BondAdjustment, BondStepView, BondView, ChatBondsView } from '@shared/types'
import { clampScore, type BondScale } from '@shared/bonds'
import { transaction } from '../chat/chatRepository'

/**
 * Bonds: how each character feels about you, per chat (see migration 14).
 *
 * A bond is never changed in place. addStep() saves a NEW row with the new scores and
 * marks the old row as replaced, so every step of the history stays. Callers that
 * come from the memory system (approving a suggestion) write the source links and
 * record_history themselves; adjust() does both, because there you are the source.
 */
export class BondRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  /** The current bond of one character in one chat, or undefined if there is none yet. */
  current(conversationId: string, characterId: string): BondRow | undefined {
    return this.getDb()
      .prepare('SELECT * FROM bonds WHERE conversation_id = ? AND character_id = ? AND superseded_by_id IS NULL')
      .get(conversationId, characterId) as unknown as BondRow | undefined
  }

  /**
   * Saves one change. `changes` move the scores (kept within -10..+10). A null
   * `feeling` keeps the old words. Must run inside a transaction.
   */
  addStep(
    conversationId: string,
    characterId: string,
    change: { changes: Record<BondScale, number>; feeling: string | null; why: string; changedBy: 'ai-approved' | 'user' }
  ): { id: string; before: string | null; after: string } {
    const db = this.getDb()
    const latest = this.current(conversationId, characterId)
    // A bond hidden by a rewind starts again from zero, but still continues its history.
    const old = latest && !latest.archived_at ? latest : undefined
    const next = {
      trust: clampScore((old?.trust ?? 0) + change.changes.trust),
      affection: clampScore((old?.affection ?? 0) + change.changes.affection),
      respect: clampScore((old?.respect ?? 0) + change.changes.respect)
    }
    const id = randomUUID()
    // The old row points at the new one, before the new one exists: check that link at COMMIT.
    db.exec('PRAGMA defer_foreign_keys = ON;')
    if (latest) db.prepare('UPDATE bonds SET superseded_by_id = ? WHERE id = ?').run(id, latest.id)
    db.prepare(
      `INSERT INTO bonds (id, conversation_id, character_id, trust, affection, respect, feeling,
                          trust_change, affection_change, respect_change, why, changed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      conversationId,
      characterId,
      next.trust,
      next.affection,
      next.respect,
      change.feeling === null ? (old?.feeling ?? '') : change.feeling.trim(),
      // What actually moved (a score already at +10 does not move further).
      next.trust - (old?.trust ?? 0),
      next.affection - (old?.affection ?? 0),
      next.respect - (old?.respect ?? 0),
      change.why.trim(),
      change.changedBy
    )
    const snapshot = (rid: string) => JSON.stringify(db.prepare('SELECT * FROM bonds WHERE id = ?').get(rid))
    return { id, before: old ? snapshot(old.id) : null, after: snapshot(id) }
  }

  /**
   * You set a bond yourself, to the scores you typed. This is your approval, so it is
   * saved straight away, with "by you" as its source.
   */
  adjust(conversationId: string, characterId: string, input: BondAdjustment): void {
    const db = this.getDb()
    transaction(db, () => {
      const conv = db.prepare('SELECT id FROM conversations WHERE id = ?').get(conversationId)
      if (!conv) throw new Error('That chat no longer exists.')
      const character = db.prepare('SELECT id FROM characters WHERE id = ?').get(characterId)
      if (!character) throw new Error('That character no longer exists.')
      const latest = this.current(conversationId, characterId)
      const old = latest && !latest.archived_at ? latest : undefined
      const target = {
        trust: clampScore(Number(input.trust) || 0),
        affection: clampScore(Number(input.affection) || 0),
        respect: clampScore(Number(input.respect) || 0)
      }
      const feeling = input.feeling.trim().slice(0, 200)
      const changes = {
        trust: target.trust - (old?.trust ?? 0),
        affection: target.affection - (old?.affection ?? 0),
        respect: target.respect - (old?.respect ?? 0)
      }
      const sameFeeling = feeling === (old?.feeling ?? '')
      if (old && !changes.trust && !changes.affection && !changes.respect && sameFeeling) throw new Error('Nothing was changed.')
      const step = this.addStep(conversationId, characterId, {
        changes,
        // Exactly what you typed: an emptied box clears the words.
        feeling,
        why: input.why.slice(0, 2000),
        changedBy: 'user'
      })
      this.record(step.id, latest?.id ?? null, 'Adjusted by you')
    })
  }

  /** Everything the chat's Bonds window shows. */
  forChat(conversationId: string, userName: string, portraitUrl: (characterId: string) => string | null): ChatBondsView {
    const db = this.getDb()
    const rows = db
      .prepare(
        `SELECT b.*, c.name FROM bonds b JOIN characters c ON c.id = b.character_id
          WHERE b.conversation_id = ? AND b.superseded_by_id IS NULL AND b.archived_at IS NULL
          ORDER BY b.created_at DESC`
      )
      .all(conversationId) as unknown as Array<BondRow & { name: string }>
    const bonds: BondView[] = rows.map((r) => ({
      characterId: r.character_id,
      name: r.name,
      portraitUrl: portraitUrl(r.character_id),
      trust: r.trust,
      affection: r.affection,
      respect: r.respect,
      feeling: r.feeling,
      updatedAt: r.created_at,
      history: this.history(conversationId, r.character_id)
    }))
    const pending = db
      .prepare(
        "SELECT COUNT(*) AS n FROM memory_proposals WHERE kind = 'bond' AND status = 'pending' AND source_conversation_id = ?"
      )
      .get(conversationId) as { n: number }
    const conv = db.prepare('SELECT persona_character_id FROM conversations WHERE id = ?').get(conversationId) as
      | { persona_character_id: string | null }
      | undefined
    const taken = new Set(rows.map((r) => r.character_id))
    const others = (
      db
        .prepare('SELECT id, name, is_persona FROM characters WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE')
        .all() as Array<{ id: string; name: string; is_persona: number }>
    )
      // Not yourself, and not someone who already has a bond here.
      .filter((c) => !taken.has(c.id) && c.id !== conv?.persona_character_id && c.name.toLowerCase() !== userName.trim().toLowerCase())
      .map((c) => ({ id: c.id, name: c.name }))
    return { conversationId, userName, bonds, pendingSuggestions: Number(pending.n), otherCharacters: others }
  }

  /** Every step of one bond, newest first. */
  history(conversationId: string, characterId: string): BondStepView[] {
    const db = this.getDb()
    const rows = db
      .prepare('SELECT * FROM bonds WHERE conversation_id = ? AND character_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(conversationId, characterId) as unknown as BondRow[]
    return rows.map((r) => ({
      id: r.id,
      trust: r.trust,
      affection: r.affection,
      respect: r.respect,
      feeling: r.feeling,
      trustChange: r.trust_change,
      affectionChange: r.affection_change,
      respectChange: r.respect_change,
      why: r.why,
      byYou: r.changed_by === 'user',
      createdAt: r.created_at,
      sources: (
        db
          .prepare(
            "SELECT source_type, source_id, excerpt FROM source_refs WHERE record_table = 'bonds' AND record_id = ? ORDER BY created_at"
          )
          .all(r.id) as Array<{ source_type: string; source_id: string | null; excerpt: string }>
      )
        .filter((s) => s.source_type === 'message')
        .map((s) => ({ messageId: s.source_id, excerpt: s.excerpt }))
    }))
  }

  /** The current bonds of a chat, for the narrator's prompt. Most recently changed first. */
  forPrompt(conversationId: string, limit = 20): PromptBond[] {
    return (
      this.getDb()
        .prepare(
          `SELECT b.trust, b.affection, b.respect, b.feeling, c.name FROM bonds b
             JOIN characters c ON c.id = b.character_id
            WHERE b.conversation_id = ? AND b.superseded_by_id IS NULL AND b.archived_at IS NULL AND c.archived_at IS NULL
            ORDER BY b.created_at DESC LIMIT ?`
        )
        .all(conversationId, limit) as unknown as PromptBond[]
    ).map((b) => ({ ...b }))
  }

  /**
   * Deletes a chat's bonds and their source links. Only for deleting the chat itself
   * forever: the caller must have switched deleting on (withDeletesAllowed).
   */
  deleteForChat(conversationId: string): void {
    const db = this.getDb()
    db.prepare(
      "DELETE FROM source_refs WHERE record_table = 'bonds' AND record_id IN (SELECT id FROM bonds WHERE conversation_id = ?)"
    ).run(conversationId)
    db.prepare('DELETE FROM bonds WHERE conversation_id = ?').run(conversationId)
  }

  // ------------------------------------------------------------- internals

  private record(id: string, beforeId: string | null, excerpt: string): void {
    const db = this.getDb()
    const snapshot = (rid: string) => JSON.stringify(db.prepare('SELECT * FROM bonds WHERE id = ?').get(rid))
    db.prepare(
      `INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt)
       VALUES (?, 'bonds', ?, 'user', NULL, ?)`
    ).run(randomUUID(), id, excerpt)
    db.prepare(
      `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
       VALUES ('bonds', ?, ?, ?, ?, 'user')`
    ).run(id, beforeId ? 'update' : 'create', beforeId ? snapshot(beforeId) : null, snapshot(id))
  }
}

export interface BondRow {
  id: string
  conversation_id: string
  character_id: string
  trust: number
  affection: number
  respect: number
  feeling: string
  trust_change: number
  affection_change: number
  respect_change: number
  why: string
  changed_by: 'ai-approved' | 'user'
  superseded_by_id: string | null
  created_at: string
  archived_at: string | null
}

export interface PromptBond {
  name: string
  trust: number
  affection: number
  respect: number
  feeling: string
}

