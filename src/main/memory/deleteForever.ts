// "Delete forever" for memories in the World memory Removed tab.
//
// Remove only hides a memory (archived_at). This erases removed memories from the
// world for good, so the Removed tab can be cleared out. Only memories that are
// already removed can be deleted forever, and a few are always kept, with a reason
// the user is shown:
//
//  * characters with pictures (portraits, galleries, expressions, even ones in
//    Recently deleted pictures) and places with scene backgrounds. Pictures can
//    cost NovelAI Anlas, so they are never thrown away as a side effect. Delete
//    the pictures first, or restore the memory.
//  * your personas, and characters a chat still uses (an old character chat, a
//    message, or a bond in a chat).
//  * memories that another memory names as its source.
//
// Deleting a character, place or group also deletes the facts that only make sense
// with it, which the normal view already hides once it is removed: relationships it
// is part of, what a character knows, and world state about it. Events it took part
// in stay; only its name is taken off them. Older versions of a deleted fact (its
// edit history) go with it. record_history keeps its permanent before/after copies.

import type { DatabaseSync } from 'node:sqlite'
import type { DeleteForeverResult, KeptReason, MemoryKind } from '@shared/types'
import { MEMORY_TABLES } from '@shared/memoryFields'
import { withDeletesAllowed } from '../chat/chatRepository'

const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

/** Kinds that can be removed, and so deleted forever. Bonds live with their chat. */
const DELETABLE: MemoryKind[] = ['character', 'location', 'faction', 'relationship', 'event', 'world_state', 'knowledge', 'lore', 'thread']

type Item = { kind: MemoryKind; id: string }

export function deleteMemoriesForever(db: DatabaseSync, items: Item[]): DeleteForeverResult {
  const kept: DeleteForeverResult['kept'] = []
  let done = 0
  const has = (sql: string, ...args: string[]) => db.prepare(sql).get(...args) !== undefined
  const wanted = new Set(items.map((i) => i.id))

  withDeletesAllowed(db, () => {
    // Version chains point at each other, so foreign keys are checked at COMMIT.
    db.exec('PRAGMA defer_foreign_keys = ON;')
    for (const { kind, id } of items) {
      if (!DELETABLE.includes(kind)) throw new Error('That kind of memory cannot be deleted forever.')
      const table = MEMORY_TABLES[kind]
      const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined
      if (!row) continue // already gone (for example with a character deleted just before)
      const keep = (reason: KeptReason) => kept.push({ kind, id, reason })
      if (row.archived_at === null) {
        keep('not-removed')
        continue
      }
      if (kind === 'character') {
        if (Number(row.is_persona) === 1) {
          keep('persona')
          continue
        }
        if (has('SELECT 1 FROM images WHERE character_id = ? LIMIT 1', id)) {
          keep('pictures')
          continue
        }
        if (
          has(
            `SELECT 1 FROM conversations WHERE character_id = ?1 OR persona_character_id = ?1
             UNION ALL SELECT 1 FROM messages WHERE speaker_character_id = ?1 OR persona_character_id = ?1
             UNION ALL SELECT 1 FROM bonds WHERE character_id = ?1 LIMIT 1`,
            id
          )
        ) {
          keep('chat')
          continue
        }
      }
      if (kind === 'location' && has('SELECT 1 FROM backgrounds WHERE location_id = ? LIMIT 1', id)) {
        keep('pictures')
        continue
      }
      // Another memory says it came from this one: keep it so that source still exists.
      const usedAsSource = db
        .prepare(`SELECT record_id FROM source_refs WHERE source_type IN ('lore_entry', 'event') AND source_id = ?`)
        .all(id) as Array<{ record_id: string }>
      if (usedAsSource.some((s) => !wanted.has(s.record_id))) {
        keep('source')
        continue
      }

      if (kind === 'character' || kind === 'location' || kind === 'faction') eraseEntity(db, kind, id)
      else eraseFact(db, kind, id)
      done++
    }
  })
  return { done, kept }
}

/** Erases one row with everything that belongs only to it: sources, search data, waiting suggestions. */
function eraseRow(db: DatabaseSync, kind: MemoryKind, id: string): void {
  const table = MEMORY_TABLES[kind]
  db.prepare('DELETE FROM source_refs WHERE record_table = ? AND record_id = ?').run(table, id)
  db.prepare('DELETE FROM memory_vectors WHERE record_key = ?').run(`${kind}:${id}`)
  // A suggestion still waiting to change this memory has nothing left to change.
  db.prepare(
    `UPDATE memory_proposals SET status = 'superseded', reviewed_at = ${NOW},
            review_note = 'Its memory was deleted forever'
      WHERE status = 'pending' AND target_table = ? AND target_id = ?`
  ).run(table, id)
  db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id)
}

/** A fact and all of its older versions (each edit added a new row on top of the old one). */
function eraseFact(db: DatabaseSync, kind: MemoryKind, id: string): void {
  const chain = olderVersions(db, kind, id)
  for (const rowId of [id, ...chain]) {
    if (kind === 'event') {
      db.prepare('DELETE FROM event_participants WHERE event_id = ?').run(rowId)
      // Other memories that mention when this happened just lose that link.
      db.prepare('UPDATE relationships SET started_by_event_id = NULL WHERE started_by_event_id = ?').run(rowId)
      db.prepare('UPDATE relationships SET ended_by_event_id = NULL WHERE ended_by_event_id = ?').run(rowId)
      db.prepare('UPDATE world_state SET valid_from_event_id = NULL WHERE valid_from_event_id = ?').run(rowId)
      db.prepare('UPDATE character_knowledge SET learned_at_event_id = NULL WHERE learned_at_event_id = ?').run(rowId)
    }
    eraseRow(db, kind, rowId)
  }
}

function olderVersions(db: DatabaseSync, kind: MemoryKind, id: string): string[] {
  const link =
    kind === 'event' ? 'superseded_by_event_id' : kind === 'world_state' || kind === 'knowledge' ? 'superseded_by_id' : null
  if (!link) return []
  const table = MEMORY_TABLES[kind]
  const found: string[] = []
  let next = [id]
  while (next.length) {
    const rows = next.flatMap(
      (n) => db.prepare(`SELECT id FROM ${table} WHERE ${link} = ?`).all(n) as Array<{ id: string }>
    )
    next = rows.map((r) => r.id).filter((r) => !found.includes(r) && r !== id)
    found.push(...next)
  }
  return found
}

function eraseEntity(db: DatabaseSync, kind: 'character' | 'location' | 'faction', id: string): void {
  // Facts that hang on it go with it (the normal view already hides them).
  for (const r of db
    .prepare(
      `SELECT id FROM relationships WHERE (source_type = ?1 AND source_id = ?2) OR (target_type = ?1 AND target_id = ?2)`
    )
    .all(kind, id) as Array<{ id: string }>)
    eraseRow(db, 'relationship', r.id)
  for (const r of db
    .prepare('SELECT id FROM world_state WHERE subject_type = ? AND subject_id = ? AND superseded_by_id IS NULL')
    .all(kind, id) as Array<{ id: string }>)
    eraseFact(db, 'world_state', r.id)
  if (kind === 'character')
    for (const r of db
      .prepare('SELECT id FROM character_knowledge WHERE character_id = ? AND superseded_by_id IS NULL')
      .all(id) as Array<{ id: string }>)
      eraseFact(db, 'knowledge', r.id)
  // Anything left over (a version chain whose newest row was already gone).
  db.prepare('DELETE FROM world_state WHERE subject_type = ? AND subject_id = ?').run(kind, id)
  if (kind === 'character') db.prepare('DELETE FROM character_knowledge WHERE character_id = ?').run(id)

  // What others know ABOUT it stays, as a plain fact without the link.
  for (const k of db
    .prepare('SELECT * FROM character_knowledge WHERE subject_type = ? AND subject_id = ?')
    .all(kind, id) as Array<Record<string, unknown>>) {
    db.prepare("UPDATE character_knowledge SET subject_type = 'fact', subject_id = NULL WHERE id = ?").run(k.id as string)
    const after = db.prepare('SELECT * FROM character_knowledge WHERE id = ?').get(k.id as string)
    db.prepare(
      `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
       VALUES ('character_knowledge', ?, 'update', ?, ?, 'system')`
    ).run(k.id as string, JSON.stringify(k), JSON.stringify(after))
  }
  // Events stay; it is just taken off them.
  db.prepare('DELETE FROM event_participants WHERE entity_type = ? AND entity_id = ?').run(kind, id)
  if (kind === 'location') {
    db.prepare('UPDATE events SET location_id = NULL WHERE location_id = ?').run(id)
    db.prepare('UPDATE locations SET parent_location_id = NULL WHERE parent_location_id = ?').run(id)
    // Its pins come off the maps; a map that showed this place stays, as a plain map.
    db.prepare('DELETE FROM map_pins WHERE location_id = ?').run(id)
    db.prepare('UPDATE maps SET location_id = NULL WHERE location_id = ?').run(id)
  }
  eraseRow(db, kind, id)
}
