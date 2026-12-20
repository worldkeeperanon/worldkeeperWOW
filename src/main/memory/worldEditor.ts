import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { MemoryFields, MemoryHistoryEntry, MemoryKind } from '@shared/types'
import { MEMORY_FIELDS, MEMORY_KIND_LABELS, MEMORY_TABLES, describeFields, originalFlag } from '@shared/memoryFields'
import { transaction } from '../chat/chatRepository'
import { MemoryRepository, cleanFields, jsonText, parseArray, parseObject, splitList } from './memoryRepository'
import { threadStatus } from '@shared/memoryFields'

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

/** Kinds that are permanent history: an edit saves a new version that replaces the old one. */
const VERSIONED: MemoryKind[] = ['event', 'world_state', 'knowledge']

type Row = Record<string, string | number | null>

/**
 * The world editor: memories you add and change yourself.
 *
 * Your own edits are your approval, so they go straight into the world, without
 * Memory review. They still follow the same rules as everything else:
 *  - every record gets a source link, here "Added by you" or "Edited by you";
 *  - every change is copied to record_history (before and after), so the History
 *    list can show, and bring back, any earlier version;
 *  - events, world facts and character knowledge are never rewritten: an edit adds
 *    a new version and marks the old one as replaced by it.
 */
export class WorldEditor {
  private readonly repo: MemoryRepository

  constructor(private readonly getDb: () => DatabaseSync) {
    this.repo = new MemoryRepository(getDb)
  }

  /** Adds a new memory. Returns its id. */
  add(kind: MemoryKind, input: MemoryFields): string {
    const db = this.getDb()
    return transaction(db, () => {
      this.table(kind)
      const f = this.checked(kind, input)
      if (kind === 'character' || kind === 'location' || kind === 'faction') {
        const existing = this.repo.findEntity(f.name, [kind])
        if (existing)
          throw new Error(`A ${MEMORY_KIND_LABELS[kind].toLowerCase()} called "${existing.name}" is already saved. Edit that one instead.`)
      }
      if (kind === 'lore') {
        const existing = this.repo.findLore(f.title)
        if (existing) throw new Error(`A lore entry called "${existing.title}" is already saved. Edit that one instead.`)
      }
      if (kind === 'thread') {
        const existing = this.repo.findThread(f.title)
        if (existing) throw new Error(`A story thread called "${existing.title}" is already saved. Edit that one instead.`)
      }
      if (kind === 'character') f.aliases = this.cleanAliases(f.name, f.aliases)
      const applied = this.repo.apply(kind, f, null, null)
      this.addSource(applied.table, applied.id, 'Added by you')
      this.history(applied.table, applied.id, applied.changeType, applied.before, applied.after)
      return applied.id
    })
  }

  /**
   * Changes a memory. Returns the id of the memory afterwards: the same id, or for
   * events, world facts and character knowledge the id of the new version.
   */
  edit(kind: MemoryKind, id: string, input: MemoryFields): string {
    const db = this.getDb()
    const table = this.table(kind)
    return transaction(db, () => {
      const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined
      if (!row) throw new Error('That memory no longer exists.')
      if (row.archived_at) throw new Error('That memory was removed. Restore it before editing it.')
      if (row.superseded_by_id || row.superseded_by_event_id || row.status === 'superseded')
        throw new Error('That is an old version. Edit the current one instead.')
      const f = this.checked(kind, input)
      if (JSON.stringify(f) === JSON.stringify(this.rowToFields(kind, row))) throw new Error('Nothing was changed.')

      const snapshot = (rid: string) => JSON.stringify(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(rid))
      const before = snapshot(id)

      if (VERSIONED.includes(kind)) {
        const newId = this.saveNewVersion(kind, row, f)
        this.copySources(table, id, newId)
        this.addSource(table, newId, 'Edited by you')
        this.history(table, newId, 'update', before, snapshot(newId))
        return newId
      }

      this.updateInPlace(kind, row, f)
      this.addSource(table, id, 'Edited by you')
      this.history(table, id, 'update', before, snapshot(id))
      return id
    })
  }

  /** The memory's current values, ready to fill the edit form. */
  fields(kind: MemoryKind, id: string): MemoryFields {
    const row = this.getDb().prepare(`SELECT * FROM ${this.table(kind)} WHERE id = ?`).get(id) as Row | undefined
    if (!row) throw new Error('That memory no longer exists.')
    return this.rowToFields(kind, row)
  }

  /** Every saved version of a memory, newest first. */
  historyOf(kind: MemoryKind, id: string): MemoryHistoryEntry[] {
    const db = this.getDb()
    const table = this.table(kind)
    const current = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined
    if (!current) throw new Error('That memory no longer exists.')

    // For kinds that keep versions as separate rows, collect the whole chain.
    const ids = [id]
    const link = kind === 'event' ? 'superseded_by_event_id' : VERSIONED.includes(kind) ? 'superseded_by_id' : null
    if (link) {
      let prev = db.prepare(`SELECT id FROM ${table} WHERE ${link} = ?`).get(id) as { id: string } | undefined
      while (prev && !ids.includes(prev.id)) {
        ids.push(prev.id)
        prev = db.prepare(`SELECT id FROM ${table} WHERE ${link} = ?`).get(prev.id) as { id: string } | undefined
      }
    }

    const rows = db
      .prepare(
        `SELECT h.change_type, h.changed_by, h.changed_at, h.before_json, h.after_json, p.proposed_by
           FROM record_history h LEFT JOIN memory_proposals p ON p.id = h.proposal_id
          WHERE h.record_table = ? AND h.record_id IN (${ids.map(() => '?').join(', ')})
          ORDER BY h.id`
      )
      .all(table, ...ids) as Array<{
      change_type: MemoryHistoryEntry['change']
      changed_by: string
      changed_at: string
      before_json: string | null
      after_json: string | null
      proposed_by: string | null
    }>

    const entry = (change: MemoryHistoryEntry['change'], by: MemoryHistoryEntry['by'], at: string, json: string | null) => {
      const snap = change === 'archive' || change === 'restore' || !json ? null : (parseObject(json) as Row)
      const fields = snap ? this.rowToFields(kind, snap) : null
      return { change, by, at, fields, title: fields ? describeFields(kind, fields) : '' }
    }

    const out: MemoryHistoryEntry[] = []
    // Saved before history was kept (for example a character card): show where it started.
    if (!rows.some((r) => r.change_type === 'create')) {
      const first = rows.find((r) => r.before_json && r.change_type === 'update')
      if (first) out.push(entry('create', 'unknown', String(parseObject(first.before_json!).created_at ?? ''), first.before_json))
      else if (rows.length === 0) out.push(entry('create', 'unknown', String(current.created_at), JSON.stringify(current)))
    }
    for (const r of rows) {
      const by: MemoryHistoryEntry['by'] =
        r.changed_by === 'user' ? 'you' : r.changed_by === 'system' ? 'app' : r.proposed_by === 'user' ? 'import' : 'ai'
      // An event moved on the Timeline: only its place in the story changed.
      if (kind === 'event' && r.change_type === 'update' && r.before_json && r.after_json && isMove(r.before_json, r.after_json)) {
        out.push({ change: 'move', by, at: r.changed_at, fields: null, title: '' })
        continue
      }
      out.push(entry(r.change_type, by, r.changed_at, r.after_json))
    }
    return out.reverse()
  }

  // ------------------------------------------------------------------ saving

  private checked(kind: MemoryKind, input: MemoryFields): MemoryFields {
    const f = cleanFields(kind, input)
    for (const spec of MEMORY_FIELDS[kind]) if (spec.required && !f[spec.key]) throw new Error(`Fill in "${spec.label}".`)
    return f
  }

  /** Other names, without the main name and without repeats. */
  private cleanAliases(name: string, aliases: string): string {
    const out: string[] = []
    for (const a of splitList(aliases))
      if (a.toLowerCase() !== name.toLowerCase() && !out.some((x) => x.toLowerCase() === a.toLowerCase())) out.push(a)
    return out.join(', ')
  }

  /** Characters, places, groups, relationships and lore are changed in place; history keeps the old copy. */
  private updateInPlace(kind: MemoryKind, row: Row, f: MemoryFields): void {
    const db = this.getDb()
    const id = String(row.id)
    switch (kind) {
      case 'character':
      case 'location':
      case 'faction': {
        const clash = this.repo.findEntity(f.name, [kind])
        if (clash && clash.id !== id)
          throw new Error(`Another ${MEMORY_KIND_LABELS[kind].toLowerCase()} is already called "${clash.name}".`)
        const details = parseObject(String(row.details ?? '{}')) as { memoryNotes?: string[]; insideName?: string; original?: boolean }
        // Notes added by later approvals were shown in the Summary box, so they are now part of it.
        delete details.memoryNotes
        if (kind === 'character') {
          const flag = originalFlag(f.original)
          if (flag === 'yes') details.original = true
          else if (flag === 'no') delete details.original
          const aliases = splitList(this.cleanAliases(f.name, f.aliases))
          db.prepare(`UPDATE characters SET name = ?, aliases = ?, summary = ?, details = ?, updated_at = ${NOW} WHERE id = ?`).run(
            f.name,
            JSON.stringify(aliases),
            f.summary,
            JSON.stringify(details),
            id
          )
        } else if (kind === 'location') {
          let parentId: string | null = null
          delete details.insideName
          if (f.inside) {
            const parent = this.repo.findEntity(f.inside, ['location'])
            if (parent) {
              // Walk up from the new parent: reaching this place would make a loop.
              let at: string | null = parent.id
              while (at) {
                if (at === id) throw new Error(`"${f.name}" cannot be inside "${parent.name}", because "${parent.name}" is inside it.`)
                at = (db.prepare('SELECT parent_location_id AS p FROM locations WHERE id = ?').get(at) as { p: string | null } | undefined)?.p ?? null
              }
              parentId = parent.id
            } else details.insideName = f.inside
          }
          db.prepare(
            `UPDATE locations SET name = ?, location_type = ?, parent_location_id = ?, summary = ?, details = ?, updated_at = ${NOW} WHERE id = ?`
          ).run(f.name, f.type, parentId, f.summary, JSON.stringify(details), id)
        } else {
          db.prepare(`UPDATE factions SET name = ?, faction_type = ?, summary = ?, details = ?, updated_at = ${NOW} WHERE id = ?`).run(
            f.name,
            f.type,
            f.summary,
            JSON.stringify(details),
            id
          )
        }
        return
      }
      case 'relationship': {
        const from = this.repo.requireEntity(f.from, ['character', 'faction'])
        const to = this.repo.requireEntity(f.to, ['character', 'faction'])
        db.prepare(
          `UPDATE relationships SET source_type = ?, source_id = ?, target_type = ?, target_id = ?, relationship_type = ?,
                  description = ?, updated_at = ${NOW} WHERE id = ?`
        ).run(from.kind, from.id, to.kind, to.id, f.relation, f.description, id)
        return
      }
      case 'lore': {
        const clash = this.repo.findLore(f.title)
        if (clash && clash.id !== id) throw new Error(`Another lore entry is already called "${clash.title}".`)
        db.prepare(`UPDATE lore_entries SET title = ?, category = ?, keywords = ?, content = ?, updated_at = ${NOW} WHERE id = ?`).run(
          f.title,
          f.category,
          JSON.stringify(splitList(f.keywords)),
          f.content,
          id
        )
        return
      }
      case 'thread': {
        const clash = this.repo.findThread(f.title)
        if (clash && clash.id !== id) throw new Error(`Another story thread is already called "${clash.title}".`)
        const status = threadStatus(f.status)
        db.prepare(
          `UPDATE story_threads SET title = ?, thread_type = ?, description = ?, involves = ?, status = ?, resolution = ?,
                  resolved_at = ${status === 'resolved' ? `COALESCE(resolved_at, ${NOW})` : 'NULL'}, updated_at = ${NOW}
            WHERE id = ?`
        ).run(f.title, f.type, f.description, JSON.stringify(splitList(f.involves)), status, f.resolution, id)
        return
      }
      default:
        throw new Error('This kind of memory is saved as a new version.')
    }
  }

  /** Events, world facts and character knowledge: add a new row and mark the old one as replaced. */
  private saveNewVersion(kind: MemoryKind, row: Row, f: MemoryFields): string {
    const db = this.getDb()
    const oldId = String(row.id)
    switch (kind) {
      case 'event': {
        const applied = this.repo.apply('event', f, null, (row.conversation_id as string | null) ?? null)
        // Keep its place in the story's order.
        db.prepare('UPDATE events SET sort_order = ? WHERE id = ?').run(row.sort_order, applied.id)
        db.prepare(`UPDATE events SET status = 'superseded', superseded_by_event_id = ? WHERE id = ?`).run(applied.id, oldId)
        return applied.id
      }
      case 'world_state': {
        const subject = this.repo.resolveSubject(f.subject)
        const clash = db
          .prepare(
            `SELECT id FROM world_state WHERE subject_type = ? AND subject_id IS ? AND key = ? COLLATE NOCASE
               AND superseded_by_id IS NULL AND id <> ?`
          )
          .get(subject.kind, subject.id, f.key, oldId) as { id: string } | undefined
        if (clash) throw new Error(`"${f.subject}" already has a "${f.key}" fact. Edit that one instead.`)
        const newId = randomUUID()
        // The old row points at the new one before it exists, so links are checked at the end.
        db.exec('PRAGMA defer_foreign_keys = ON;')
        db.prepare('UPDATE world_state SET superseded_by_id = ? WHERE id = ?').run(newId, oldId)
        db.prepare('INSERT INTO world_state (id, subject_type, subject_id, key, value) VALUES (?, ?, ?, ?, ?)').run(
          newId,
          subject.kind,
          subject.id,
          f.key,
          JSON.stringify(f.value)
        )
        return newId
      }
      case 'knowledge': {
        const applied = this.repo.apply('knowledge', f, (row.learned_in_message_id as string | null) ?? null, null)
        db.prepare('UPDATE character_knowledge SET superseded_by_id = ? WHERE id = ?').run(applied.id, oldId)
        return applied.id
      }
      default:
        throw new Error('This kind of memory is changed in place.')
    }
  }

  /** The new version keeps the old version's sources: the chat messages still back it up. */
  private copySources(table: string, fromId: string, toId: string): void {
    const db = this.getDb()
    const rows = db
      .prepare(`SELECT source_type, source_id, excerpt FROM source_refs WHERE record_table = ? AND record_id = ? ORDER BY created_at`)
      .all(table, fromId) as Array<{ source_type: string; source_id: string | null; excerpt: string }>
    for (const r of rows)
      db.prepare(
        'INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(randomUUID(), table, toId, r.source_type, r.source_id, r.excerpt)
  }

  /** Adds an "Added by you" or "Edited by you" source, once per record. */
  private addSource(table: string, id: string, label: string): void {
    const db = this.getDb()
    const has = db
      .prepare(`SELECT 1 FROM source_refs WHERE record_table = ? AND record_id = ? AND source_type = 'user' AND excerpt = ?`)
      .get(table, id, label)
    if (has) return
    db.prepare(
      `INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt) VALUES (?, ?, ?, 'user', NULL, ?)`
    ).run(randomUUID(), table, id, label)
  }

  private history(table: string, id: string, change: 'create' | 'update', before: string | null, after: string): void {
    this.getDb()
      .prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES (?, ?, ?, ?, ?, 'user')`
      )
      .run(table, id, change, before, after)
  }

  // ----------------------------------------------------------------- reading

  private table(kind: MemoryKind): string {
    if (kind === 'bond') throw new Error("Bonds are changed from the chat's Bonds window.")
    if (kind === 'time') throw new Error("Time is changed from the chat's clock.")
    if (kind === 'rumour') throw new Error('Rumours are changed on the Rumours page.')
    const table = MEMORY_TABLES[kind]
    if (!table) throw new Error('Unknown kind of memory.')
    return table
  }

  private nameOf(id: string | null | undefined): string {
    if (!id) return ''
    const db = this.getDb()
    for (const t of ['characters', 'locations', 'factions']) {
      const r = db.prepare(`SELECT name FROM ${t} WHERE id = ?`).get(id) as { name: string } | undefined
      if (r) return r.name
    }
    return ''
  }

  /** Turns a database row (or a saved copy of one) into the fields of the edit form. */
  rowToFields(kind: MemoryKind, r: Row): MemoryFields {
    const s = (v: unknown) => (v === null || v === undefined ? '' : String(v))
    const withNotes = (summary: unknown, details: unknown) => {
      const notes = (parseObject(s(details) || '{}') as { memoryNotes?: string[] }).memoryNotes ?? []
      return [s(summary), ...notes].filter((x) => x.trim()).join('\n\n')
    }
    let out: MemoryFields
    switch (kind) {
      case 'character':
        out = {
          name: s(r.name),
          aliases: parseArray(s(r.aliases) || '[]').join(', '),
          summary: withNotes(r.summary, r.details),
          original: (parseObject(s(r.details) || '{}') as { original?: boolean }).original ? 'yes' : 'no'
        }
        break
      case 'location': {
        const insideName = (parseObject(s(r.details) || '{}') as { insideName?: string }).insideName ?? ''
        out = {
          name: s(r.name),
          type: s(r.location_type),
          inside: this.nameOf(r.parent_location_id as string | null) || insideName,
          summary: withNotes(r.summary, r.details)
        }
        break
      }
      case 'faction':
        out = { name: s(r.name), type: s(r.faction_type), summary: withNotes(r.summary, r.details) }
        break
      case 'relationship':
        out = {
          from: this.nameOf(r.source_id as string),
          relation: s(r.relationship_type),
          to: this.nameOf(r.target_id as string),
          description: s(r.description)
        }
        break
      case 'event': {
        // Names that were not in the world when it was saved are kept as "Where:" and
        // "With:" lines in the details. Put them back in their own boxes.
        let where = this.nameOf(r.location_id as string | null)
        const who = (
          this.getDb().prepare('SELECT entity_id FROM event_participants WHERE event_id = ?').all(s(r.id)) as Array<{ entity_id: string }>
        )
          .map((p) => this.nameOf(p.entity_id))
          .filter(Boolean)
        const lines: string[] = []
        for (const line of s(r.description).split('\n')) {
          const m = /^(Where|With): (.+)$/.exec(line)
          if (m && m[1] === 'Where' && !where) where = m[2]
          else if (m && m[1] === 'With') who.push(m[2])
          else lines.push(line)
        }
        out = { title: s(r.title), description: lines.join('\n'), when: s(r.in_world_time), where, participants: who.join(', ') }
        break
      }
      case 'world_state':
        out = {
          subject: r.subject_type === 'world' ? 'world' : this.nameOf(r.subject_id as string),
          key: s(r.key),
          value: jsonText(s(r.value))
        }
        break
      case 'knowledge':
        out = {
          character: this.nameOf(r.character_id as string),
          belief: s(r.belief),
          about: this.nameOf(r.subject_id as string | null),
          accurate: r.is_accurate === 1 ? 'yes' : r.is_accurate === 0 ? 'no' : 'unknown'
        }
        break
      case 'lore':
        out = {
          title: s(r.title),
          category: s(r.category),
          keywords: parseArray(s(r.keywords) || '[]').join(', '),
          content: s(r.content)
        }
        break
      case 'thread':
        out = {
          title: s(r.title),
          type: s(r.thread_type),
          description: s(r.description),
          involves: parseArray(s(r.involves) || '[]').join(', '),
          status: s(r.status) || 'open',
          resolution: s(r.resolution)
        }
        break
      case 'bond':
        throw new Error("Bonds are changed from the chat's Bonds window.")
      case 'time':
        throw new Error("Time is changed from the chat's clock.")
      case 'rumour':
        throw new Error('Rumours are changed on the Rumours page.')
    }
    return cleanFields(kind, out)
  }
}

/** True when two copies of an event differ only in their place in the story (sort_order). */
function isMove(beforeJson: string, afterJson: string): boolean {
  const before = parseObject(beforeJson)
  const after = parseObject(afterJson)
  if (before.id !== after.id || before.sort_order === after.sort_order) return false
  return Object.keys({ ...before, ...after }).every((k) => k === 'sort_order' || before[k] === after[k])
}
