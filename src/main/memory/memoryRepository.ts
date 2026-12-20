import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type {
  BulkResult,
  DeleteForeverResult,
  EarlierImport,
  MemoryFields,
  MemoryKind,
  MemoryProposalView,
  MemoryRecordView,
  MemorySourceView,
  WorldMemoryView
} from '@shared/types'
import { MEMORY_FIELDS, MEMORY_KIND_LABELS, MEMORY_TABLES, threadStatus, rumourKind, rumourTruth, originalFlag } from '@shared/memoryFields'
import { transaction } from '../chat/chatRepository'
import { deleteMemoriesForever } from './deleteForever'
import { ClockRepository } from '../world/clockRepository'
import { RumourRepository } from '../world/rumourRepository'
import { advanceClock, formatClock, parseDaysPassed, parseTimeOfDay } from '@shared/calendar'
import { BondRepository } from '../bonds/bondRepository'
import { changesOf, describeChanges, formatChange } from '@shared/bonds'
import type { KnownEntity } from './extractionPrompt'
import type { ParsedFact } from './parseFacts'

/**
 * Everything the memory system stores: suggestions, scans, and approved memories.
 *
 * Like ChatRepository it never keeps a database of its own. It asks for the open
 * universe's database each time, so it can only see the universe that is open.
 *
 * The one rule this file exists to keep: AI suggestions become world records ONLY in
 * approve(), which runs when you press Approve. approve() also writes the source
 * links (source_refs) and a before/after copy (record_history) in the same
 * transaction, so a memory can never be saved without its source and history.
 */
export class MemoryRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  // ----------------------------------------------------------------- scans

  startScan(conversationId: string, automatic: boolean, model: string | null): string {
    const id = randomUUID()
    this.getDb()
      .prepare('INSERT INTO memory_scans (id, conversation_id, automatic, model) VALUES (?, ?, ?, ?)')
      .run(id, conversationId, automatic ? 1 : 0, model)
    return id
  }

  finishScan(
    id: string,
    outcome: {
      status: 'done' | 'failed' | 'cancelled'
      firstMessageId?: string | null
      lastMessageId?: string | null
      messageCount?: number
      proposalCount?: number
      droppedCount?: number
      rawResponse?: string | null
      error?: string | null
    }
  ): void {
    this.getDb()
      .prepare(
        `UPDATE memory_scans SET status = ?, first_message_id = ?, last_message_id = ?, message_count = ?,
                proposal_count = ?, dropped_count = ?, raw_response = ?, error = ?, finished_at = ${NOW}
          WHERE id = ?`
      )
      .run(
        outcome.status,
        outcome.firstMessageId ?? null,
        outcome.lastMessageId ?? null,
        outcome.messageCount ?? 0,
        outcome.proposalCount ?? 0,
        outcome.droppedCount ?? 0,
        outcome.rawResponse ?? null,
        outcome.error ?? null,
        id
      )
  }

  /**
   * Of the messages on screen, how far have finished scans read? Returns the index of
   * the last message already read (or -1).
   *
   * Each scan starts right after the last message read on its branch, so a scan's last
   * message and everything above it in the tree has been read. If you switch to another
   * version of a message, the new branch counts as read only up to where it splits off.
   */
  lastScannedIndex(conversationId: string, visibleIds: string[]): number {
    const rows = this.getDb()
      .prepare(
        `WITH RECURSIVE read_ids(id) AS (
           SELECT last_message_id FROM memory_scans
            WHERE conversation_id = ? AND status = 'done' AND last_message_id IS NOT NULL
           UNION
           SELECT m.parent_message_id FROM messages m JOIN read_ids r ON m.id = r.id
            WHERE m.parent_message_id IS NOT NULL
         )
         SELECT id FROM read_ids`
      )
      .all(conversationId) as Array<{ id: string }>
    const read = new Set(rows.map((r) => r.id))
    let last = -1
    for (let i = 0; i < visibleIds.length; i++) {
      if (!read.has(visibleIds[i])) break
      last = i
    }
    return last
  }

  lastScanAt(conversationId: string): string | null {
    const row = this.getDb()
      .prepare(
        "SELECT MAX(finished_at) AS at FROM memory_scans WHERE conversation_id = ? AND status = 'done'"
      )
      .get(conversationId) as { at: string | null }
    return row.at
  }

  // ------------------------------------------------------------- proposals

  /** Saves the checked facts from one scan as pending suggestions. */
  addProposals(scanId: string, conversationId: string, model: string | null, facts: ParsedFact[]): number {
    const db = this.getDb()
    return transaction(db, () => {
      for (const fact of facts) {
        const target = this.isEntity(fact.kind)
          ? this.findEntity(fact.fields.name, [fact.kind])
          : fact.kind === 'thread'
            ? this.findThread(fact.fields.title)
            : null
        db.prepare(
          `INSERT INTO memory_proposals
             (id, status, change_type, target_table, target_id, payload, reasoning, proposed_by, model,
              source_conversation_id, source_message_id, kind, sources, scan_id)
           VALUES (?, 'pending', ?, ?, ?, ?, ?, 'ai', ?, ?, ?, ?, ?, ?)`
        ).run(
          randomUUID(),
          target ? 'update' : 'create',
          MEMORY_TABLES[fact.kind],
          target?.id ?? null,
          JSON.stringify(fact.fields),
          fact.reasoning,
          model,
          conversationId,
          fact.sources[0]?.messageId ?? null,
          fact.kind,
          JSON.stringify(fact.sources),
          scanId
        )
      }
      return facts.length
    })
  }

  pendingCount(): number {
    return Number(
      (this.getDb().prepare("SELECT COUNT(*) AS n FROM memory_proposals WHERE status = 'pending'").get() as { n: number }).n
    )
  }

  /** Suggestions waiting for review (or, with `reviewed`, the latest reviewed ones). */
  listProposals(reviewed = false): MemoryProposalView[] {
    const rows = this.getDb()
      .prepare(
        `SELECT p.*, c.title AS conversation_title
           FROM memory_proposals p
           LEFT JOIN conversations c ON c.id = p.source_conversation_id
          WHERE p.kind IS NOT NULL AND ${reviewed ? "p.status <> 'pending'" : "p.status = 'pending'"}
          ORDER BY ${reviewed ? 'p.reviewed_at DESC LIMIT 200' : 'p.created_at, p.rowid'}`
      )
      .all() as unknown as ProposalRow[]
    const views = rows.map((r) => this.toView(r))
    if (reviewed) return views
    // Show new characters, places and factions first: other facts often refer to them.
    const order: MemoryKind[] = ['character', 'location', 'faction', 'lore', 'relationship', 'event', 'world_state', 'knowledge', 'thread', 'bond', 'time', 'rumour']
    return views.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
  }

  getProposal(id: string): MemoryProposalView {
    const row = this.getDb()
      .prepare(
        `SELECT p.*, c.title AS conversation_title FROM memory_proposals p
           LEFT JOIN conversations c ON c.id = p.source_conversation_id WHERE p.id = ?`
      )
      .get(id) as ProposalRow | undefined
    if (!row || !row.kind) throw new Error('That suggestion no longer exists.')
    return this.toView(row)
  }

  reject(id: string, note = ''): void {
    const row = this.requirePending(id)
    this.getDb()
      .prepare(`UPDATE memory_proposals SET status = 'rejected', reviewed_at = ${NOW}, review_note = ? WHERE id = ?`)
      .run(note.trim() || null, row.id)
  }

  /**
   * Rejects many suggestions at once (Reject all). One transaction: all or nothing.
   * Suggestions that were already reviewed are skipped.
   */
  rejectMany(ids: string[]): BulkResult {
    const db = this.getDb()
    return transaction(db, () => {
      const update = db.prepare(
        `UPDATE memory_proposals SET status = 'rejected', reviewed_at = ${NOW}, review_note = ? WHERE id = ? AND status = 'pending'`
      )
      let done = 0
      for (const id of new Set(ids)) done += Number(update.run(BULK_NOTE, id).changes)
      return { done, failed: 0, firstError: null }
    })
  }

  /**
   * Approves many suggestions at once (Approve all). New characters, places and
   * groups go first, because other facts often refer to them. Each is saved on its
   * own, so one that cannot be saved (for example a name that is not in the world)
   * stays waiting with its warning while the rest are saved.
   */
  approveMany(ids: string[]): BulkResult {
    const db = this.getDb()
    const order: MemoryKind[] = ['character', 'location', 'faction', 'lore', 'relationship', 'event', 'world_state', 'knowledge', 'thread', 'bond', 'time', 'rumour']
    const rows = [...new Set(ids)]
      .map((id) => db.prepare('SELECT id, kind FROM memory_proposals WHERE id = ?').get(id) as { id: string; kind: MemoryKind } | undefined)
      .filter((r): r is { id: string; kind: MemoryKind } => !!r)
      .map((r, i) => ({ ...r, i }))
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.i - b.i)
    let done = 0
    let failed = ids.length - rows.length
    let firstError: string | null = failed ? 'That suggestion no longer exists.' : null
    for (const r of rows) {
      try {
        this.approve(r.id)
        done++
      } catch (e) {
        failed++
        firstError ??= (e as Error).message
      }
    }
    return { done, failed, firstError }
  }

  /**
   * Approves a suggestion, optionally with your edits, and saves it to the world.
   * All of it happens in one transaction: the record, its source links, its history
   * entry and the suggestion's new status are saved together or not at all.
   */
  approve(id: string, editedFields?: MemoryFields): MemoryProposalView {
    const db = this.getDb()
    transaction(db, () => {
      const row = this.requirePending(id)
      const kind = row.kind as MemoryKind
      const original = parseObject(row.payload) as MemoryFields
      const fields = cleanFields(kind, editedFields ?? (row.edited_payload ? parseObject(row.edited_payload) : original))
      for (const spec of MEMORY_FIELDS[kind])
        if (spec.required && !fields[spec.key]) throw new Error(`Fill in "${spec.label}" before approving.`)

      const sources = this.liveSources(parseSources(row.sources))
      if (sources.length === 0)
        throw new Error('The message this came from was deleted, so it has no source. Reject it instead.')

      const firstMessageId = sources.find((s) => s.messageId)?.messageId ?? null
      const applied = this.apply(kind, fields, firstMessageId, row.source_conversation_id, isReplacing(row.payload))

      // One lorebook note per memory: a newer imported file's note takes the place of
      // notes from older files (a re-import used to stack them). Chat sources stay.
      for (const importId of new Set(sources.flatMap((s) => (s.importId ? [s.importId] : []))))
        db.prepare(
          `DELETE FROM source_refs
            WHERE record_table = ? AND record_id = ? AND source_type = 'import' AND source_id <> ?`
        ).run(applied.table, applied.id, importId)
      for (const s of sources) {
        db.prepare(
          `INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(randomUUID(), applied.table, applied.id, s.importId ? 'import' : 'message', s.importId ?? s.messageId, s.excerpt)
      }
      db.prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, proposal_id, changed_by)
         VALUES (?, ?, ?, ?, ?, ?, 'ai-approved')`
      ).run(applied.table, applied.id, applied.changeType, applied.before, applied.after, id)

      const edited = JSON.stringify(fields) !== JSON.stringify(cleanFields(kind, original))
      db.prepare(
        `UPDATE memory_proposals
            SET status = 'approved', reviewed_at = ${NOW}, edited_payload = ?, target_id = ?, change_type = ?
          WHERE id = ?`
      ).run(edited ? JSON.stringify(fields) : null, applied.id, applied.changeType, id)
    })
    return this.getProposal(id)
  }

  // ------------------------------------------------------- saving to the world

  /**
   * Writes fields into the world tables. Callers must already be inside a transaction
   * and must write the source links and history themselves (approve() and the
   * world editor both do).
   */
  apply(
    kind: MemoryKind,
    f: MemoryFields,
    firstMessageId: string | null,
    conversationId: string | null,
    /**
     * From an updated lorebook (see ImportConfirm.replacesImportId): a character, place,
     * group or lore entry that already exists gets this text instead of the old one,
     * rather than having it added on. The record itself stays, so its pictures do too,
     * and the old text is kept in its history.
     */
    replace = false
  ): { table: string; id: string; changeType: 'create' | 'update'; before: string | null; after: string } {
    const db = this.getDb()
    const table = MEMORY_TABLES[kind]
    const snapshot = (id: string) => JSON.stringify(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id))

    switch (kind) {
      case 'character':
      case 'location':
      case 'faction': {
        const existing = this.findEntity(f.name, [kind])
        if (existing) {
          // Already in the world: add the new information without losing the old.
          const before = snapshot(existing.id)
          // Only characters have other names.
          const row = db
            .prepare(`SELECT summary, ${kind === 'character' ? 'aliases, ' : ''}details FROM ${table} WHERE id = ?`)
            .get(existing.id) as {
            summary: string
            aliases?: string
            details: string
          }
          const details = parseObject(row.details) as { memoryNotes?: string[]; original?: boolean }
          // The OC tag: "yes" or "no" sets it, an empty box keeps what was there.
          if (kind === 'character') {
            const flag = originalFlag(f.original)
            if (flag === 'yes') details.original = true
            else if (flag === 'no') delete details.original
          }
          let summary = row.summary
          if (f.summary) {
            // Only a record with this exact name is replaced. A match on another name
            // (an entry merged into someone else on purpose) still adds a note.
            if ((replace && nameKey(existing.name) === nameKey(f.name)) || !summary.trim()) summary = f.summary
            else details.memoryNotes = addNote(details.memoryNotes ?? [], f.summary, summary, replace)
          }
          if (kind === 'character') {
            const aliases = parseArray(row.aliases ?? '[]')
            for (const a of splitList(f.aliases))
              if (!aliases.some((x) => x.toLowerCase() === a.toLowerCase()) && a.toLowerCase() !== f.name.toLowerCase())
                aliases.push(a)
            db.prepare(`UPDATE characters SET aliases = ? WHERE id = ?`).run(JSON.stringify(aliases), existing.id)
          }
          if (kind === 'location' && f.inside) {
            const parent = this.findEntity(f.inside, ['location'])
            if (parent && parent.id !== existing.id)
              db.prepare('UPDATE locations SET parent_location_id = COALESCE(parent_location_id, ?) WHERE id = ?').run(
                parent.id,
                existing.id
              )
          }
          db.prepare(`UPDATE ${table} SET summary = ?, details = ?, updated_at = ${NOW} WHERE id = ?`).run(
            summary,
            JSON.stringify(details),
            existing.id
          )
          return { table, id: existing.id, changeType: 'update', before, after: snapshot(existing.id) }
        }
        const id = randomUUID()
        if (kind === 'character') {
          db.prepare('INSERT INTO characters (id, name, aliases, summary, details) VALUES (?, ?, ?, ?, ?)').run(
            id,
            f.name,
            JSON.stringify(splitList(f.aliases)),
            f.summary,
            JSON.stringify(originalFlag(f.original) === 'yes' ? { original: true } : {})
          )
        } else if (kind === 'location') {
          const parent = f.inside ? this.findEntity(f.inside, ['location']) : null
          db.prepare(
            'INSERT INTO locations (id, name, location_type, parent_location_id, summary, details) VALUES (?, ?, ?, ?, ?, ?)'
          ).run(id, f.name, f.type, parent?.id ?? null, f.summary, JSON.stringify(f.inside && !parent ? { insideName: f.inside } : {}))
        } else {
          db.prepare('INSERT INTO factions (id, name, faction_type, summary) VALUES (?, ?, ?, ?)').run(
            id,
            f.name,
            f.type,
            f.summary
          )
        }
        return { table, id, changeType: 'create', before: null, after: snapshot(id) }
      }

      case 'relationship': {
        const from = this.requireEntity(f.from, ['character', 'faction'])
        const to = this.requireEntity(f.to, ['character', 'faction'])
        const id = randomUUID()
        db.prepare(
          `INSERT INTO relationships (id, source_type, source_id, target_type, target_id, relationship_type, description)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(id, from.kind, from.id, to.kind, to.id, f.relation, f.description)
        return { table, id, changeType: 'create', before: null, after: snapshot(id) }
      }

      case 'event': {
        const where = f.where ? this.findEntity(f.where, ['location']) : null
        const order = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM events').get() as { n: number }).n
        const id = randomUUID()
        // Names that are not in the world yet stay readable in the description.
        const missing = [
          ...(f.where && !where ? [`Where: ${f.where}`] : []),
          ...splitList(f.participants)
            .filter((n) => !this.findEntity(n, ['character', 'faction', 'location']))
            .map((n) => `With: ${n}`)
        ]
        const description = [f.description, ...missing].filter(Boolean).join('\n')
        db.prepare(
          `INSERT INTO events (id, title, description, in_world_time, sort_order, location_id, conversation_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(id, f.title, description, f.when, order, where?.id ?? null, conversationId)
        const seen = new Set<string>()
        for (const name of splitList(f.participants)) {
          const e = this.findEntity(name, ['character', 'faction', 'location'])
          if (!e || seen.has(e.id)) continue
          seen.add(e.id)
          db.prepare('INSERT INTO event_participants (event_id, entity_type, entity_id) VALUES (?, ?, ?)').run(
            id,
            e.kind,
            e.id
          )
        }
        return { table, id, changeType: 'create', before: null, after: snapshot(id) }
      }

      case 'world_state': {
        const subject = this.resolveSubject(f.subject)
        const current = db
          .prepare(
            `SELECT id FROM world_state WHERE subject_type = ? AND subject_id IS ? AND key = ? COLLATE NOCASE
               AND superseded_by_id IS NULL`
          )
          .get(subject.kind, subject.id, f.key) as { id: string } | undefined
        const id = randomUUID()
        // The old value is kept and points at the new one, so the history of the fact survives.
        // Foreign keys are checked at COMMIT for this step, because the old row points at
        // the new row before the new row exists.
        db.exec('PRAGMA defer_foreign_keys = ON;')
        if (current) db.prepare('UPDATE world_state SET superseded_by_id = ? WHERE id = ?').run(id, current.id)
        db.prepare('INSERT INTO world_state (id, subject_type, subject_id, key, value) VALUES (?, ?, ?, ?, ?)').run(
          id,
          subject.kind,
          subject.id,
          current ? (db.prepare('SELECT key FROM world_state WHERE id = ?').get(current.id) as { key: string }).key : f.key,
          JSON.stringify(f.value)
        )
        return {
          table,
          id,
          changeType: current ? 'update' : 'create',
          before: current ? snapshot(current.id) : null,
          after: snapshot(id)
        }
      }

      case 'knowledge': {
        const character = this.requireEntity(f.character, ['character'])
        const about = f.about ? this.findEntity(f.about, ['character', 'location', 'faction']) : null
        const id = randomUUID()
        const accurate = f.accurate === 'yes' ? 1 : f.accurate === 'no' ? 0 : null
        const belief = about || !f.about ? f.belief : `${f.belief} (about ${f.about})`
        db.prepare(
          `INSERT INTO character_knowledge
             (id, character_id, subject_type, subject_id, belief, is_accurate, learned_in_message_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(id, character.id, about?.kind ?? 'fact', about?.id ?? null, belief, accurate, firstMessageId)
        return { table, id, changeType: 'create', before: null, after: snapshot(id) }
      }

      case 'bond': {
        // A bond belongs to the chat the suggestion came from (see migration 14).
        if (!conversationId)
          throw new Error('This bond change has no chat (it may have been deleted), so it cannot be saved. Reject it instead.')
        const character = this.requireEntity(f.character, ['character'])
        const changes = changesOf(f)
        if (!changes.trust && !changes.affection && !changes.respect && !f.feeling)
          throw new Error('Give at least one change (for example +1) or how they feel now, before approving.')
        const step = new BondRepository(this.getDb).addStep(conversationId, character.id, {
          changes,
          feeling: f.feeling || null,
          why: f.why,
          changedBy: 'ai-approved'
        })
        return { table, id: step.id, changeType: step.before ? 'update' : 'create', before: step.before, after: step.after }
      }

      case 'time': {
        // Time belongs to the chat the suggestion came from.
        if (!conversationId)
          throw new Error('This time change has no chat (it may have been deleted), so it cannot be saved. Reject it instead.')
        const clocks = new ClockRepository(this.getDb)
        const days = parseDaysPassed(f.days, clocks.config())
        const timeOfDay = parseTimeOfDay(f.time_of_day)
        if (!days && !timeOfDay) throw new Error('Give the days passed or the time of day, before approving.')
        const next = advanceClock(clocks.now(conversationId), { days, timeOfDay })
        const step = clocks.addStep(conversationId, { day: next.day, timeOfDay: next.timeOfDay, why: f.why, changedBy: 'ai-approved', messageId: firstMessageId })
        return { table, id: step.id, changeType: step.before ? 'update' : 'create', before: step.before, after: step.after }
      }

      case 'rumour': {
        if (!conversationId)
          throw new Error('This rumour has no chat (it may have been deleted), so it cannot be saved. Reject it instead.')
        const saved = new RumourRepository(this.getDb).insert(
          { kind: rumourKind(f.type), headline: f.headline, details: f.details, heardAt: f.heard_at, truth: rumourTruth(f.truth), conversationId },
          firstMessageId
        )
        return { table, id: saved.id, changeType: 'create', before: null, after: saved.after }
      }

      case 'lore': {
        const keywords = splitList(f.keywords)
        const existing = this.findLore(f.title)
        if (existing) {
          // Same title already saved: add the new text and keywords, keep the old.
          const before = snapshot(existing.id)
          const row = db.prepare('SELECT content, keywords, category FROM lore_entries WHERE id = ?').get(existing.id) as {
            content: string
            keywords: string
            category: string
          }
          const content = replace
            ? f.content
            : row.content.includes(f.content)
              ? row.content
              : [row.content, f.content].filter(Boolean).join('\n\n')
          const merged = replace ? [] : [...parseArray(row.keywords)]
          for (const k of keywords) if (!merged.some((m) => m.toLowerCase() === k.toLowerCase())) merged.push(k)
          db.prepare(`UPDATE lore_entries SET content = ?, keywords = ?, category = ?, updated_at = ${NOW} WHERE id = ?`).run(
            content,
            JSON.stringify(merged),
            replace ? f.category || row.category : row.category || f.category,
            existing.id
          )
          return { table, id: existing.id, changeType: 'update', before, after: snapshot(existing.id) }
        }
        const id = randomUUID()
        db.prepare('INSERT INTO lore_entries (id, title, category, content, keywords) VALUES (?, ?, ?, ?, ?)').run(
          id,
          f.title,
          f.category,
          f.content,
          JSON.stringify(keywords)
        )
        return { table, id, changeType: 'create', before: null, after: snapshot(id) }
      }

      case 'thread': {
        const status = threadStatus(f.status)
        const involves = splitList(f.involves)
        const existing = this.findThread(f.title)
        if (existing) {
          // The same thread again: usually it moved on or was resolved. Add what is new, keep the old.
          const before = snapshot(existing.id)
          const row = db.prepare('SELECT * FROM story_threads WHERE id = ?').get(existing.id) as Record<string, string | null>
          const description =
            !f.description || (row.description ?? '').includes(f.description)
              ? (row.description ?? '')
              : [row.description, f.description].filter(Boolean).join('\n\n')
          const merged = parseArray(row.involves ?? '[]')
          for (const n of involves) if (!merged.some((m) => m.toLowerCase() === n.toLowerCase())) merged.push(n)
          const resolution = status === 'resolved' ? f.resolution || row.resolution || '' : ''
          db.prepare(
            `UPDATE story_threads SET thread_type = ?, description = ?, involves = ?, status = ?, resolution = ?,
                    resolved_at = ${status === 'resolved' ? `COALESCE(resolved_at, ${NOW})` : 'NULL'}, updated_at = ${NOW}
              WHERE id = ?`
          ).run(row.thread_type || f.type.toLowerCase(), description, JSON.stringify(merged), status, resolution, existing.id)
          return { table, id: existing.id, changeType: 'update', before, after: snapshot(existing.id) }
        }
        const id = randomUUID()
        db.prepare(
          `INSERT INTO story_threads (id, title, thread_type, description, involves, status, resolution, conversation_id, resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${status === 'resolved' ? NOW : 'NULL'})`
        ).run(id, f.title, f.type.toLowerCase(), f.description, JSON.stringify(involves), status, status === 'resolved' ? f.resolution : '', conversationId)
        return { table, id, changeType: 'create', before: null, after: snapshot(id) }
      }
    }
  }

  /**
   * A saved story thread with this title. Capitals, a leading "the" and end punctuation
   * are ignored ("Who sent the letter?" = "who sent the letter"). Open threads win
   * over resolved ones with the same title.
   */
  findThread(title: string | undefined): { id: string; title: string; status: 'open' | 'resolved' } | null {
    const wanted = threadKey(title ?? '')
    if (!wanted) return null
    const rows = this.getDb()
      .prepare("SELECT id, title, status FROM story_threads WHERE archived_at IS NULL ORDER BY status = 'open' DESC, updated_at DESC")
      .all() as Array<{ id: string; title: string; status: 'open' | 'resolved' }>
    return rows.find((r) => threadKey(r.title) === wanted) ?? null
  }

  /** Titles of the open story threads, for the AI's list when it looks for memories. */
  openThreadTitles(): string[] {
    return (
      this.getDb()
        .prepare("SELECT title FROM story_threads WHERE archived_at IS NULL AND status = 'open' ORDER BY updated_at DESC LIMIT 40")
        .all() as Array<{ title: string }>
    ).map((r) => r.title)
  }

  /** A saved lore entry with this title (capitals ignored). */
  findLore(title: string | undefined): { id: string; title: string } | null {
    const wanted = (title ?? '').trim().toLowerCase()
    if (!wanted) return null
    const row = this.getDb()
      .prepare('SELECT id, title FROM lore_entries WHERE archived_at IS NULL AND lower(trim(title)) = ?')
      .get(wanted) as { id: string; title: string } | undefined
    return row ?? null
  }

  /**
   * Saves suggestions made from an imported card or lorebook. The file's contents are
   * kept in `imports`, and each suggestion points at it as its source. Nothing joins
   * the world until you approve it in Memory review.
   */
  addImportProposals(
    file: { fileName: string; format: string; rawJson: string },
    items: Array<{ kind: MemoryKind; fields: MemoryFields; excerpt: string }>,
    /** True for a new version of an earlier import: approving replaces old text instead of adding to it. */
    replace = false
  ): number {
    const db = this.getDb()
    return transaction(db, () => {
      const importId = randomUUID()
      db.prepare('INSERT INTO imports (id, file_name, format, raw_json) VALUES (?, ?, ?, ?)').run(
        importId,
        file.fileName,
        file.format,
        file.rawJson
      )
      for (const item of items) {
        const fields = cleanFields(item.kind, item.fields)
        const target =
          item.kind === 'lore' ? this.findLore(fields.title) : this.isEntity(item.kind) ? this.findEntity(fields.name, [item.kind]) : null
        const source: StoredSource = { messageId: null, importId, excerpt: item.excerpt.slice(0, 300), verified: true }
        db.prepare(
          `INSERT INTO memory_proposals
             (id, status, change_type, target_table, target_id, payload, reasoning, proposed_by, kind, sources)
           VALUES (?, 'pending', ?, ?, ?, ?, ?, 'user', ?, ?)`
        ).run(
          randomUUID(),
          target ? 'update' : 'create',
          MEMORY_TABLES[item.kind],
          target?.id ?? null,
          // The replace mark rides along in the stored suggestion. cleanFields() drops
          // it everywhere else, so it never shows up as a field.
          JSON.stringify(replace ? { ...fields, [REPLACE_MARK]: 'yes' } : fields),
          `Imported from ${file.fileName}`,
          item.kind,
          JSON.stringify([source])
        )
      }
      return items.length
    })
  }

  /** Files imported before that still have memories in this world, newest first. */
  earlierImports(): EarlierImport[] {
    const db = this.getDb()
    const imports = db.prepare('SELECT id, file_name, created_at FROM imports ORDER BY created_at DESC').all() as Array<{
      id: string
      file_name: string
      created_at: string
    }>
    const out: EarlierImport[] = []
    for (const i of imports) {
      let records = 0
      for (const table of IMPORT_TABLES) {
        records += (
          db
            .prepare(
              `SELECT COUNT(DISTINCT t.id) AS n FROM ${table} t
                 JOIN source_refs s ON s.record_table = ? AND s.record_id = t.id
                WHERE s.source_type = 'import' AND s.source_id = ? AND t.archived_at IS NULL`
            )
            .get(table, i.id) as { n: number }
        ).n
      }
      if (records > 0) out.push({ id: i.id, fileName: i.file_name, importedAt: i.created_at, records })
    }
    return out
  }

  /**
   * For a new version of an imported file: moves the old file's lore, relationships,
   * events, world state and character knowledge to Removed (they can be restored),
   * because the new file brings its own. Characters, places and groups are never
   * touched here: the new file updates them in place, so their pictures, backgrounds
   * and links stay. A memory that also came from a chat or another file is kept.
   */
  removeImportedFacts(importId: string): number {
    const db = this.getDb()
    const items: Array<{ kind: MemoryKind; id: string }> = []
    for (const kind of REPLACEABLE_KINDS) {
      const table = MEMORY_TABLES[kind]
      const rows = db
        .prepare(
          `SELECT DISTINCT t.id FROM ${table} t
             JOIN source_refs s ON s.record_table = ? AND s.record_id = t.id
            WHERE s.source_type = 'import' AND s.source_id = ? AND t.archived_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM source_refs o WHERE o.record_table = ? AND o.record_id = t.id
                                 AND NOT (o.source_type = 'import' AND o.source_id = ?))`
        )
        .all(table, importId, table, importId) as Array<{ id: string }>
      for (const r of rows) items.push({ kind, id: r.id })
    }
    return this.setRemovedMany(items, true).done
  }

  // ---------------------------------------------------------- name matching

  /** Names of everything already saved, for the AI's KNOWN list. */
  knownEntities(): KnownEntity[] {
    const db = this.getDb()
    const out: KnownEntity[] = []
    for (const r of db.prepare('SELECT name, aliases FROM characters WHERE archived_at IS NULL ORDER BY updated_at DESC').all() as Array<{
      name: string
      aliases: string
    }>)
      out.push({ kind: 'character', name: r.name, aliases: parseArray(r.aliases) })
    for (const r of db.prepare('SELECT name FROM locations WHERE archived_at IS NULL ORDER BY updated_at DESC').all() as Array<{ name: string }>)
      out.push({ kind: 'location', name: r.name, aliases: [] })
    for (const r of db.prepare('SELECT name FROM factions WHERE archived_at IS NULL ORDER BY updated_at DESC').all() as Array<{ name: string }>)
      out.push({ kind: 'faction', name: r.name, aliases: [] })
    return out
  }

  /** Names of your personas' copies in this universe. */
  personaNames(): string[] {
    return (this.getDb().prepare('SELECT name FROM characters WHERE is_persona = 1').all() as Array<{ name: string }>).map(
      (r) => r.name
    )
  }

  /**
   * Finds a saved character, location or faction by name or other name, ignoring
   * capitals and a leading "the". Kinds are searched in the order given.
   */
  findEntity(
    name: string | undefined,
    kinds: Array<'character' | 'location' | 'faction'>
  ): { kind: 'character' | 'location' | 'faction'; id: string; name: string } | null {
    const wanted = nameKey(name ?? '')
    if (!wanted) return null
    const db = this.getDb()
    for (const kind of kinds) {
      const table = MEMORY_TABLES[kind]
      const rows = db
        .prepare(`SELECT id, name${kind === 'character' ? ', aliases' : ''} FROM ${table} WHERE archived_at IS NULL`)
        .all() as Array<{ id: string; name: string; aliases?: string }>
      const hit = rows.find(
        (r) => nameKey(r.name) === wanted || parseArray(r.aliases ?? '[]').some((a) => nameKey(a) === wanted)
      )
      if (hit) return { kind, id: hit.id, name: hit.name }
    }
    return null
  }

  requireEntity(name: string, kinds: Array<'character' | 'location' | 'faction'>) {
    const e = this.findEntity(name, kinds)
    if (!e)
      throw new Error(
        `"${name}" is not in this world yet. Add or approve a ${kinds.map((k) => MEMORY_KIND_LABELS[k].toLowerCase()).join(' or ')} for them first, or change the name.`
      )
    return e
  }

  resolveSubject(subject: string): { kind: 'world' | 'character' | 'location' | 'faction'; id: string | null } {
    if (['world', 'the world', ''].includes(subject.trim().toLowerCase())) return { kind: 'world', id: null }
    const e = this.requireEntity(subject, ['character', 'location', 'faction'])
    return { kind: e.kind, id: e.id }
  }

  private isEntity(kind: MemoryKind): kind is 'character' | 'location' | 'faction' {
    return kind === 'character' || kind === 'location' || kind === 'faction'
  }

  // --------------------------------------------------------------- reading

  /** Everything saved in the world, with where each piece came from. */
  /** Characters tagged as original characters (OCs), not removed, by name. */
  originalCast(): Array<{ id: string; name: string; summary: string }> {
    return this.getDb()
      .prepare(
        `SELECT id, name, summary FROM characters
         WHERE archived_at IS NULL AND json_valid(details) AND json_extract(details, '$.original') = 1
         ORDER BY name COLLATE NOCASE`
      )
      .all() as Array<{ id: string; name: string; summary: string }>
  }

  worldMemory(): WorldMemoryView {
    return this.buildMemory(false)
  }

  /** Memories you removed. They can be restored. */
  removedMemory(): WorldMemoryView {
    return this.buildMemory(true)
  }

  /**
   * Removes a memory from the world. Nothing is erased: it is marked as removed
   * (archived_at), the narrator stops seeing it, and it can be restored.
   */
  removeRecord(kind: MemoryKind, id: string): void {
    this.setRemoved(kind, id, true)
  }

  restoreRecord(kind: MemoryKind, id: string): void {
    this.setRemoved(kind, id, false)
  }

  /**
   * Removes (or, with removed = false, restores) many memories at once: Remove all
   * and Restore all. One transaction, so it all happens or none of it does. Each one
   * gets its own history entry, exactly as if it had been removed by hand. Ones that
   * are already in that state are skipped.
   */
  setRemovedMany(items: Array<{ kind: MemoryKind; id: string }>, removed: boolean): BulkResult {
    const db = this.getDb()
    return transaction(db, () => {
      let done = 0
      for (const { kind, id } of items) {
        const table = MEMORY_TABLES[kind]
        if (!table) throw new Error('Unknown kind of memory.')
        const row = db.prepare(`SELECT archived_at FROM ${table} WHERE id = ?`).get(id) as { archived_at: string | null } | undefined
        if (!row || (row.archived_at !== null) === removed) continue
        this.setRemoved(kind, id, removed)
        done++
      }
      return { done, failed: 0, firstError: null }
    })
  }

  /** Erases removed memories for good. Some are always kept; the result says which and why. */
  deleteForever(items: Array<{ kind: MemoryKind; id: string }>): DeleteForeverResult {
    return deleteMemoriesForever(this.getDb(), items)
  }

  private setRemoved(kind: MemoryKind, id: string, removed: boolean): void {
    const table = MEMORY_TABLES[kind]
    if (!table) throw new Error('Unknown kind of memory.')
    const db = this.getDb()
    transaction(db, () => {
      const before = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined
      if (!before) throw new Error('That memory no longer exists.')
      if ((before.archived_at !== null) === removed)
        throw new Error(removed ? 'That memory was already removed.' : 'That memory is not removed.')
      db.prepare(`UPDATE ${table} SET archived_at = ${removed ? NOW : 'NULL'} WHERE id = ?`).run(id)
      const after = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)
      db.prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES (?, ?, ?, ?, ?, 'user')`
      ).run(table, id, removed ? 'archive' : 'restore', JSON.stringify(before), JSON.stringify(after))
    })
  }

  private buildMemory(removed: boolean): WorldMemoryView {
    const shown = removed ? 'archived_at IS NOT NULL' : 'archived_at IS NULL'
    const db = this.getDb()
    const sourcesFor = (table: string, id: string): MemoryRecordView['sources'] =>
      (
        db
          .prepare(
            `SELECT s.excerpt, s.source_type, s.source_id, m.conversation_id, c.title, i.file_name
               FROM source_refs s
               LEFT JOIN messages m ON s.source_type = 'message' AND m.id = s.source_id
               LEFT JOIN conversations c ON c.id = m.conversation_id
               LEFT JOIN imports i ON s.source_type = 'import' AND i.id = s.source_id
              WHERE s.record_table = ? AND s.record_id = ? ORDER BY s.created_at`
          )
          .all(table, id) as Array<{
          excerpt: string
          source_type: string
          source_id: string | null
          conversation_id: string | null
          title: string | null
          file_name: string | null
        }>
      ).map((r) => ({
        excerpt: r.excerpt,
        messageId: r.source_type === 'message' ? r.source_id : null,
        conversationId: r.conversation_id,
        conversationTitle: r.title,
        importName: r.file_name,
        importId: r.source_type === 'import' ? r.source_id : null,
        byYou: r.source_type === 'user'
      }))
    const names = new Map<string, string>()
    const gone = new Set<string>() // removed characters, places and groups
    for (const t of ['characters', 'locations', 'factions'])
      for (const r of db.prepare(`SELECT id, name, archived_at FROM ${t}`).all() as Array<{ id: string; name: string; archived_at: string | null }>) {
        names.set(r.id, r.name)
        if (r.archived_at) gone.add(r.id)
      }
    // In the normal view, facts about someone removed are hidden too (and come back on restore).
    const hiddenBy = (...ids: Array<string | null | undefined>) => !removed && ids.some((id) => id && gone.has(id))
    const nameOf = (id: string | null) => (id ? (names.get(id) ?? '?') : 'World')

    const entity = (kind: 'character' | 'location' | 'faction'): MemoryRecordView[] => {
      const table = MEMORY_TABLES[kind]
      const rows = db
        .prepare(`SELECT * FROM ${table} WHERE ${shown} ORDER BY name COLLATE NOCASE`)
        .all() as Array<Record<string, string | null>>
      return rows.map((r) => {
        const details = parseObject(r.details ?? '{}') as { memoryNotes?: string[]; personality?: string; original?: boolean }
        const isOriginal = kind === 'character' && details.original === true
        const bits: string[] = [MEMORY_KIND_LABELS[kind]]
        if (kind === 'character') {
          const aliases = parseArray(r.aliases ?? '[]')
          if (aliases.length) bits.push(`also ${aliases.join(', ')}`)
          if (details.personality !== undefined) bits.push('has a character card')
        }
        if (kind === 'location') {
          if (r.location_type) bits.push(r.location_type)
          if (r.parent_location_id) bits.push(`inside ${nameOf(r.parent_location_id)}`)
        }
        if (kind === 'faction' && r.faction_type) bits.push(r.faction_type)
        const isPersona = kind === 'character' && Number(r.is_persona) === 1
        if (isPersona) bits.push('Your persona')
        const hasPictures =
          removed &&
          ((kind === 'character' && db.prepare('SELECT 1 FROM images WHERE character_id = ? LIMIT 1').get(r.id!) !== undefined) ||
            (kind === 'location' && db.prepare('SELECT 1 FROM backgrounds WHERE location_id = ? LIMIT 1').get(r.id!) !== undefined))
        if (hasPictures) bits.push('has pictures')
        return {
          id: r.id!,
          kind,
          title: r.name!,
          subtitle: bits.join(' · '),
          body: r.summary ?? '',
          // Exact repeats are hidden: "Update from lorebook" used to add a merged entry's
          // text again on every update (Kenjaku carried four copies of Noritoshi Kamo).
          notes: uniqueNotes(details.memoryNotes ?? [], r.summary ?? ''),
          sources: sourcesFor(table, r.id!),
          keywords: kind === 'character' ? parseArray(r.aliases ?? '[]') : [],
          related: kind === 'location' && r.parent_location_id ? [nameOf(r.parent_location_id)] : [],
          removedAt: r.archived_at,
          createdAt: r.created_at!,
          ...(isPersona ? { isPersona: true } : {}),
          ...(isOriginal ? { isOriginal: true } : {}),
          ...(hasPictures ? { hasPictures: true } : {})
        }
      })
    }

    const relationships = (
      db.prepare(`SELECT * FROM relationships WHERE ${shown} ORDER BY created_at`).all() as Array<Record<string, string>>
    )
      .filter((r) => !hiddenBy(r.source_id, r.target_id))
      .map((r) => ({
      id: r.id,
      kind: 'relationship' as const,
      title: `${nameOf(r.source_id)} → ${r.relationship_type} → ${nameOf(r.target_id)}`,
      subtitle: 'Relationship',
      body: r.description,
      notes: [],
      sources: sourcesFor('relationships', r.id),
      related: [nameOf(r.source_id), nameOf(r.target_id)],
      removedAt: r.archived_at,
      createdAt: r.created_at
    }))

    const events = (
      db.prepare(`SELECT * FROM events WHERE status = 'canon' AND ${shown} ORDER BY sort_order, created_at`).all() as Array<
        Record<string, string | null>
      >
    ).map((r) => {
      const who = (
        db.prepare('SELECT entity_id FROM event_participants WHERE event_id = ?').all(r.id) as Array<{ entity_id: string }>
      ).map((p) => nameOf(p.entity_id))
      const bits = ['Event']
      if (r.in_world_time) bits.push(r.in_world_time)
      if (r.location_id) bits.push(`at ${nameOf(r.location_id)}`)
      if (who.length) bits.push(`with ${who.join(', ')}`)
      return {
        id: r.id!,
        kind: 'event' as const,
        title: r.title!,
        subtitle: bits.join(' · '),
        body: r.description ?? '',
        notes: [],
        sources: sourcesFor('events', r.id!),
        related: [...who, ...(r.location_id ? [nameOf(r.location_id)] : [])],
        removedAt: r.archived_at,
        createdAt: r.created_at!
      }
    })

    const worldState = (
      db.prepare(`SELECT * FROM world_state WHERE superseded_by_id IS NULL AND ${shown} ORDER BY subject_type, key`).all() as Array<
        Record<string, string | null>
      >
    )
      .filter((r) => !hiddenBy(r.subject_id))
      .map((r) => {
      // Walk back through earlier values of the same fact.
      const history: Array<{ value: string; createdAt: string }> = []
      let prev = db.prepare('SELECT * FROM world_state WHERE superseded_by_id = ?').get(r.id) as Record<string, string> | undefined
      while (prev) {
        history.push({ value: jsonText(prev.value), createdAt: prev.created_at })
        prev = db.prepare('SELECT * FROM world_state WHERE superseded_by_id = ?').get(prev.id) as Record<string, string> | undefined
      }
      return {
        id: r.id!,
        kind: 'world_state' as const,
        title: `${nameOf(r.subject_id)}: ${r.key}`,
        subtitle: history.length ? `World state · changed ${history.length} time${history.length === 1 ? '' : 's'}` : 'World state',
        body: jsonText(r.value!),
        notes: [],
        sources: sourcesFor('world_state', r.id!),
        related: r.subject_id ? [nameOf(r.subject_id)] : [],
        removedAt: r.archived_at,
        createdAt: r.created_at!,
        history
      }
    })

    const knowledge = (
      db.prepare(`SELECT * FROM character_knowledge WHERE superseded_by_id IS NULL AND ${shown} ORDER BY created_at`).all() as Array<
        Record<string, string | number | null>
      >
    )
      .filter((r) => !hiddenBy(r.character_id as string))
      .map((r) => ({
      id: String(r.id),
      kind: 'knowledge' as const,
      title: `${nameOf(r.character_id as string)} knows`,
      subtitle: [
        'Character knowledge',
        r.subject_id ? `about ${nameOf(r.subject_id as string)}` : null,
        r.is_accurate === 1 ? 'true' : r.is_accurate === 0 ? 'not true' : null
      ]
        .filter(Boolean)
        .join(' · '),
      body: String(r.belief),
      notes: [],
      sources: sourcesFor('character_knowledge', String(r.id)),
      related: [nameOf(r.character_id as string), ...(r.subject_id ? [nameOf(r.subject_id as string)] : [])],
      removedAt: (r.archived_at as string | null) ?? null,
      createdAt: String(r.created_at)
    }))

    const lore = (
      db.prepare(`SELECT * FROM lore_entries WHERE ${shown} ORDER BY title COLLATE NOCASE`).all() as Array<
        Record<string, string | null>
      >
    ).map((r) => {
      const keywords = parseArray(r.keywords ?? '[]')
      return {
        id: r.id!,
        kind: 'lore' as const,
        title: r.title!,
        subtitle: ['Lore', r.category, keywords.length ? `keywords: ${keywords.join(', ')}` : null].filter(Boolean).join(' · '),
        body: r.content ?? '',
        notes: [],
        sources: sourcesFor('lore_entries', r.id!),
        keywords,
        removedAt: r.archived_at,
        createdAt: r.created_at!
      }
    })

    const threads = (
      db
        .prepare(`SELECT * FROM story_threads WHERE ${shown} ORDER BY status = 'open' DESC, updated_at DESC`)
        .all() as Array<Record<string, string | null>>
    ).map((r): MemoryRecordView => {
      const involves = parseArray(r.involves ?? '[]')
      const status = r.status === 'resolved' ? 'resolved' : 'open'
      const type = r.thread_type ?? ''
      const bits = ['Story thread', type ? type[0].toUpperCase() + type.slice(1) : null, status === 'resolved' ? 'resolved' : 'open']
      if (involves.length) bits.push(`involves ${involves.join(', ')}`)
      return {
        id: r.id!,
        kind: 'thread',
        title: r.title!,
        subtitle: bits.filter(Boolean).join(' · '),
        body: r.description ?? '',
        notes: [],
        sources: sourcesFor('story_threads', r.id!),
        related: involves,
        removedAt: r.archived_at,
        createdAt: r.created_at!,
        thread: { type, status, resolution: r.resolution ?? '', resolvedAt: r.resolved_at, updatedAt: r.updated_at! }
      }
    })

    return {
      lore,
      threads,
      characters: entity('character'),
      locations: entity('location'),
      factions: entity('faction'),
      relationships,
      events,
      worldState,
      knowledge
    }
  }

  // --------------------------------------------------------------- helpers

  private requirePending(id: string): ProposalRow {
    const row = this.getDb().prepare('SELECT * FROM memory_proposals WHERE id = ?').get(id) as ProposalRow | undefined
    if (!row || !row.kind) throw new Error('That suggestion no longer exists.')
    if (row.status !== 'pending') throw new Error('That suggestion was already reviewed.')
    return row
  }

  private liveSources(sources: StoredSource[]): StoredSource[] {
    const db = this.getDb()
    // Imported files are never deleted, so those sources always exist.
    return sources.filter((s) => s.importId || (s.messageId && db.prepare('SELECT 1 FROM messages WHERE id = ?').get(s.messageId)))
  }

  private toView(row: ProposalRow): MemoryProposalView {
    const kind = row.kind as MemoryKind
    const original = cleanFields(kind, parseObject(row.payload) as MemoryFields)
    const fields = row.edited_payload ? cleanFields(kind, parseObject(row.edited_payload) as MemoryFields) : original
    const stored = parseSources(row.sources)
    const live = new Set(this.liveSources(stored))
    const importNames = new Map<string, string>()
    for (const s of stored)
      if (s.importId && !importNames.has(s.importId)) {
        const r = this.getDb().prepare('SELECT file_name FROM imports WHERE id = ?').get(s.importId) as { file_name: string } | undefined
        importNames.set(s.importId, r?.file_name ?? 'an imported file')
      }
    const sources: MemorySourceView[] = stored.map((s) => ({
      messageId: s.messageId,
      importName: s.importId ? (importNames.get(s.importId) ?? null) : null,
      importId: s.importId ?? null,
      excerpt: s.excerpt,
      verified: s.verified,
      messageExists: live.has(s)
    }))

    let action: 'create' | 'update' = row.change_type === 'update' ? 'update' : 'create'
    let targetName: string | null = null
    if (row.status === 'pending') {
      const w = this.warningsFor(kind, fields, sources, row.source_conversation_id)
      action = w.action
      targetName = w.targetName
      return this.view(row, kind, fields, original, sources, action, targetName, w.warnings)
    }
    if (row.target_id && kind === 'thread') {
      const r = this.getDb().prepare('SELECT title FROM story_threads WHERE id = ?').get(row.target_id) as { title: string } | undefined
      targetName = r?.title ?? null
    } else if (row.target_id && kind === 'lore') {
      const r = this.getDb().prepare('SELECT title FROM lore_entries WHERE id = ?').get(row.target_id) as { title: string } | undefined
      targetName = r?.title ?? null
    } else if (row.target_id && this.isEntity(kind)) {
      const r = this.getDb().prepare(`SELECT name FROM ${MEMORY_TABLES[kind]} WHERE id = ?`).get(row.target_id) as
        | { name: string }
        | undefined
      targetName = r?.name ?? null
    }
    return this.view(row, kind, fields, original, sources, action, targetName, [])
  }

  private view(
    row: ProposalRow,
    kind: MemoryKind,
    fields: MemoryFields,
    original: MemoryFields,
    sources: MemorySourceView[],
    action: 'create' | 'update',
    targetName: string | null,
    warnings: string[]
  ): MemoryProposalView {
    return {
      id: row.id,
      kind,
      status: row.status,
      action,
      targetName,
      replaces: action === 'update' && isReplacing(row.payload),
      fields,
      originalFields: original,
      edited: row.edited_payload !== null && JSON.stringify(fields) !== JSON.stringify(original),
      reasoning: row.reasoning,
      sources,
      conversationId: row.source_conversation_id,
      conversationTitle: row.conversation_title,
      importName: sources.find((s) => s.importName)?.importName ?? null,
      importId: sources.find((s) => s.importId)?.importId ?? null,
      warnings,
      createdAt: row.created_at,
      reviewedAt: row.reviewed_at,
      reviewNote: row.review_note
    }
  }

  /** What approving would do now, and anything to check first. Worked out fresh each time. */
  warningsFor(
    kind: MemoryKind,
    f: MemoryFields,
    sources: MemorySourceView[],
    /** The chat the suggestion came from (bonds belong to one chat). */
    conversationId: string | null = null
  ): { action: 'create' | 'update'; targetName: string | null; warnings: string[] } {
    const warnings: string[] = []
    let action: 'create' | 'update' = 'create'
    let targetName: string | null = null
    const missing = (name: string, kinds: Array<'character' | 'location' | 'faction'>) =>
      name && !this.findEntity(name, kinds) ? name : null

    if (this.isEntity(kind)) {
      const existing = this.findEntity(f.name, [kind])
      if (existing) {
        action = 'update'
        targetName = existing.name
      }
      if (kind === 'location' && missing(f.inside, ['location']))
        warnings.push(`"${f.inside}" is not a saved location, so this place will not be linked to it yet.`)
    } else if (kind === 'relationship') {
      for (const n of [f.from, f.to])
        if (missing(n, ['character', 'faction'])) warnings.push(`"${n}" is not in this world yet. Approve them first.`)
    } else if (kind === 'event') {
      if (missing(f.where, ['location'])) warnings.push(`"${f.where}" is not a saved location; it will be noted in the details.`)
      const unknown = splitList(f.participants).filter((n) => missing(n, ['character', 'faction', 'location']))
      if (unknown.length) warnings.push(`Not in the world yet: ${unknown.join(', ')}. They will be noted in the details.`)
    } else if (kind === 'world_state') {
      if (!['world', 'the world', ''].includes(f.subject.trim().toLowerCase()) && missing(f.subject, ['character', 'location', 'faction']))
        warnings.push(`"${f.subject}" is not in this world yet. Approve them first, or change it to "world".`)
      else {
        const subject = this.findEntity(f.subject, ['character', 'location', 'faction'])
        const current = this.getDb()
          .prepare(
            `SELECT value FROM world_state WHERE subject_type = ? AND subject_id IS ? AND key = ? COLLATE NOCASE AND superseded_by_id IS NULL AND archived_at IS NULL`
          )
          .get(subject?.kind ?? 'world', subject?.id ?? null, f.key) as { value: string } | undefined
        if (current) {
          action = 'update'
          warnings.push(`Currently "${jsonText(current.value)}". The old value is kept in the history.`)
        }
      }
    } else if (kind === 'knowledge') {
      if (missing(f.character, ['character'])) warnings.push(`"${f.character}" is not in this world yet. Approve them first.`)
    } else if (kind === 'bond') {
      const character = this.findEntity(f.character, ['character'])
      if (!character) warnings.push(`"${f.character}" is not in this world yet. Approve them first.`)
      else if (conversationId) {
        const now = new BondRepository(this.getDb).current(conversationId, character.id)
        targetName = character.name
        if (now) {
          action = 'update'
          warnings.push(
            `Now: Trust ${signed(now.trust)}, Affection ${signed(now.affection)}, Respect ${signed(now.respect)}` +
              `${now.feeling ? ` ("${now.feeling}")` : ''}. Approving adds ${describeChanges(changesOf(f))}; the old values stay in the history.`
          )
        }
      }
    } else if (kind === 'time') {
      if (conversationId) {
        const clocks = new ClockRepository(this.getDb)
        const c = clocks.config()
        const now = clocks.now(conversationId)
        const next = advanceClock(now, { days: parseDaysPassed(f.days, c), timeOfDay: parseTimeOfDay(f.time_of_day) })
        action = now.started ? 'update' : 'create'
        warnings.push(`Now: ${formatClock(c, now)}. Approving makes it ${formatClock(c, next)}.`)
        if (next.rolledOver) warnings.push('That time is earlier in the day than now, so it will be the next day.')
        if (!c.configured) warnings.push('This universe has no calendar set up yet: dates use the real calendar until you set one on the Calendar page.')
      }
    } else if (kind === 'lore') {
      const existing = this.findLore(f.title)
      if (existing) {
        action = 'update'
        targetName = existing.title
      }
    } else if (kind === 'thread') {
      const existing = this.findThread(f.title)
      const status = threadStatus(f.status)
      if (existing) {
        action = 'update'
        targetName = existing.title
        if (status === 'resolved' && existing.status === 'open')
          warnings.push('Approving marks this thread as resolved. You can reopen it later.')
        else if (status === 'open' && existing.status === 'resolved') warnings.push('Approving reopens this resolved thread.')
      } else if (status === 'resolved') warnings.push('This thread is new and already resolved, so the narrator will treat it as finished.')
      const unknown = splitList(f.involves).filter((n) => missing(n, ['character', 'faction', 'location']))
      if (unknown.length) warnings.push(`Not in the world yet: ${unknown.join(', ')}. The names are kept as written.`)
    }
    if (sources.length && sources.every((s) => !s.messageExists))
      warnings.push('The message this came from was deleted.')
    else if (sources.some((s) => !s.verified))
      warnings.push("The AI's quote was not found word for word in the message. Check the source before approving.")
    return { action, targetName, warnings }
  }
}

// ------------------------------------------------------------------ internals

/** The review note on suggestions turned down with Reject all. */
const BULK_NOTE = 'Rejected with Reject all'
const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

interface ProposalRow {
  id: string
  status: MemoryProposalView['status']
  change_type: string
  target_table: string
  target_id: string | null
  payload: string
  edited_payload: string | null
  reasoning: string
  kind: string | null
  sources: string
  source_conversation_id: string | null
  source_message_id: string | null
  conversation_title: string | null
  created_at: string
  reviewed_at: string | null
  review_note: string | null
}

interface StoredSource {
  /** Set for a source in a chat. */
  messageId: string | null
  /** Set for a source in an imported file (imports.id). */
  importId?: string
  excerpt: string
  verified: boolean
}

export function parseObject(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function parseArray(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return []
  }
}

function parseSources(json: string): StoredSource[] {
  try {
    const v = JSON.parse(json) as unknown
    if (!Array.isArray(v)) return []
    return v
      .filter(
        (s): s is StoredSource =>
          !!s && typeof s === 'object' && (typeof (s as StoredSource).messageId === 'string' || typeof (s as StoredSource).importId === 'string')
      )
      .map((s) => ({
        messageId: typeof s.messageId === 'string' ? s.messageId : null,
        ...(typeof s.importId === 'string' ? { importId: s.importId } : {}),
        excerpt: String(s.excerpt ?? ''),
        verified: s.verified !== false
      }))
  } catch {
    return []
  }
}

/** Keeps only the fields this kind has, as trimmed text. */
/** Key of the hidden mark on a suggestion from an updated lorebook. */
const REPLACE_MARK = '__replace'

function isReplacing(payload: string): boolean {
  return (parseObject(payload) as Record<string, unknown>)[REPLACE_MARK] === 'yes'
}

/** Kinds an updated lorebook brings fresh, so the old file's copies are removed. */
const REPLACEABLE_KINDS: MemoryKind[] = ['lore', 'relationship', 'event', 'world_state', 'knowledge']

/** Tables whose memories can come from an import. */
const IMPORT_TABLES = ['characters', 'locations', 'factions', 'lore_entries', 'relationships', 'events', 'world_state', 'character_knowledge']

export function cleanFields(kind: MemoryKind, input: Record<string, unknown>): MemoryFields {
  const out: MemoryFields = {}
  for (const spec of MEMORY_FIELDS[kind]) {
    const v = input[spec.key]
    out[spec.key] = typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v).trim()
  }
  if (kind === 'character') out.original = originalFlag(out.original)
  if (kind === 'knowledge' && !['yes', 'no', 'unknown'].includes(out.accurate.toLowerCase())) out.accurate = 'unknown'
  if (kind === 'knowledge') out.accurate = out.accurate.toLowerCase()
  if (kind === 'thread') {
    out.status = threadStatus(out.status)
    out.type = out.type.toLowerCase()
    if (out.status === 'open') out.resolution = ''
  }
  if (kind === 'bond') {
    // Changes are kept as "+2" / "-1" / "" (none), within the allowed step.
    const c = changesOf(out)
    out.trust = formatChange(c.trust)
    out.affection = formatChange(c.affection)
    out.respect = formatChange(c.respect)
  }
  if (kind === 'time') {
    const days = parseDaysPassed(out.days)
    out.days = days ? `+${days}` : '0'
    out.time_of_day = parseTimeOfDay(out.time_of_day) ?? ''
  }
  if (kind === 'rumour') {
    out.type = rumourKind(out.type)
    out.truth = rumourTruth(out.truth)
  }
  return out
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n)
}

export function splitList(text: string | undefined): string[] {
  return (text ?? '')
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** How story thread titles are compared: like names, and end punctuation and quotes don't count. */
export function threadKey(title: string): string {
  return nameKey(title.replace(/["'“”‘’]/g, '')).replace(/[\s.?!…:;,]+$/, '')
}

function nameKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/\s+/g, ' ')
}

export function jsonText(value: string): string {
  try {
    const v = JSON.parse(value) as unknown
    return typeof v === 'string' ? v : JSON.stringify(v)
  } catch {
    return value
  }
}

/** Same text, ignoring spaces and capitals. */
const noteKey = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** Notes without exact repeats (of each other or of the main text). */
export function uniqueNotes(notes: string[], summary: string): string[] {
  const seen = new Set([noteKey(summary)])
  return notes.filter((n) => {
    const key = noteKey(n)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Adds a note to a record, unless it is already there. From an updated lorebook
 * (`replace`), a note that starts the same way (the same merged entry, e.g.
 * "Name: Noritoshi Kamo (the ancestor) Role: ...") is replaced by the newer text
 * instead of stacking up beside it.
 */
export function addNote(notes: string[], note: string, summary: string, replace: boolean): string[] {
  const key = noteKey(note)
  if (key === noteKey(summary) || notes.some((n) => noteKey(n) === key)) return uniqueNotes(notes, summary)
  const start = key.slice(0, 60)
  const kept = replace && start.length >= 20 ? notes.filter((n) => noteKey(n).slice(0, 60) !== start) : notes
  return uniqueNotes([...kept, note], summary)
}
