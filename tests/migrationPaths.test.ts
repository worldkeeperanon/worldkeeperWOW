import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS, LATEST_SCHEMA_VERSION } from '../src/main/database/migrations'
import { migrate } from '../src/main/database/connection'

describe('upgrade from every older database version', () => {
  for (let k = 1; k < LATEST_SCHEMA_VERSION; k++) {
    it(`v${k} -> latest`, () => {
      const db = new DatabaseSync(':memory:')
      db.exec('PRAGMA foreign_keys = ON;')
      for (const m of MIGRATIONS.filter((m) => m.version <= k)) { db.exec(m.sql); db.exec(`PRAGMA user_version = ${m.version}`) }
      expect(migrate(db)).toBe(LATEST_SCHEMA_VERSION)
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      expect((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check).toBe('ok')
    })
  }
})

describe('migration 26: one lorebook source per memory', () => {
  it('keeps only the newest file\'s notes, and every chat note', () => {
    const db = new DatabaseSync(':memory:')
    for (const m of MIGRATIONS.filter((m) => m.version <= 25)) { db.exec(m.sql); db.exec(`PRAGMA user_version = ${m.version}`) }
    const imp = db.prepare("INSERT INTO imports (id, file_name, format, raw_json) VALUES (?, ?, 'lorebook', '{}')")
    imp.run('i1', 'fantasy (full lorebook).json'); imp.run('i2', 'fantasy (open).json'); imp.run('i3', 'fantasy (inc ocs).json')
    const ref = db.prepare("INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt) VALUES (?, 'characters', ?, ?, ?, 'x')")
    ref.run('a1', 'arata', 'import', 'i1'); ref.run('a2', 'arata', 'import', 'i2'); ref.run('a3', 'arata', 'import', 'i3')
    ref.run('a4', 'arata', 'message', 'm1'); ref.run('a5', 'arata', 'user', null)
    ref.run('b1', 'hollowmind', 'import', 'i1'); ref.run('b2', 'hollowmind', 'import', 'i1') // two entries of one file
    ref.run('c1', 'rosalind', 'import', 'i2')
    migrate(db)
    const ids = (db.prepare('SELECT id FROM source_refs ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id)
    expect(ids).toEqual(['a3', 'a4', 'a5', 'b1', 'b2', 'c1'])
    expect((db.prepare('SELECT COUNT(*) AS n FROM imports').get() as { n: number }).n).toBe(3)
  })
})
