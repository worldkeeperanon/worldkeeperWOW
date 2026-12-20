import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

/** A short fingerprint of a memory's text, to notice when it was edited. */
export function textHash(text: string): string {
  return createHash('sha256').update(text).digest('base64url').slice(0, 22)
}

interface VectorRow {
  record_key: string
  text_hash: string
  dims: number
  vector: Uint8Array
}

/**
 * Reads and saves memory vectors in the open universe's database
 * (table memory_vectors, see migration 12).
 */
export class VectorStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Saved vectors of one model, by record key, with the text hash they were made from. */
  load(model: string): Map<string, { hash: string; vector: Float32Array }> {
    const rows = this.db
      .prepare('SELECT record_key, text_hash, dims, vector FROM memory_vectors WHERE model = ?')
      .all(model) as unknown as VectorRow[]
    const out = new Map<string, { hash: string; vector: Float32Array }>()
    for (const row of rows) {
      const bytes = new Uint8Array(row.vector) // copy, so the floats are properly aligned
      if (bytes.byteLength !== row.dims * 4) continue
      out.set(row.record_key, { hash: row.text_hash, vector: new Float32Array(bytes.buffer, bytes.byteOffset, row.dims) })
    }
    return out
  }

  save(model: string, entries: Array<{ key: string; hash: string; vector: Float32Array }>): void {
    if (entries.length === 0) return
    const insert = this.db.prepare(
      `INSERT INTO memory_vectors (record_key, model, text_hash, dims, vector) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (record_key, model) DO UPDATE SET
         text_hash = excluded.text_hash, dims = excluded.dims, vector = excluded.vector,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    )
    this.db.exec('BEGIN')
    try {
      for (const e of entries)
        insert.run(e.key, model, e.hash, e.vector.length, new Uint8Array(e.vector.buffer, e.vector.byteOffset, e.vector.byteLength))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Forgets vectors of memories that no longer exist (or were removed). */
  prune(model: string, keep: Set<string>): void {
    const rows = this.db.prepare('SELECT record_key FROM memory_vectors WHERE model = ?').all(model) as Array<{ record_key: string }>
    const stale = rows.map((r) => r.record_key).filter((k) => !keep.has(k))
    const del = this.db.prepare('DELETE FROM memory_vectors WHERE record_key = ? AND model = ?')
    for (const key of stale) del.run(key, model)
  }
}
