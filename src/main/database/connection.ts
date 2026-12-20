import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from './migrations'

// We use node:sqlite, the SQLite driver built into Node.js (and therefore into Electron).
// Because it ships inside Electron, there is no native module to compile on Windows.

export function openDatabase(filePath: string): DatabaseSync {
  const db = new DatabaseSync(filePath)
  // WAL = "write-ahead log": safer against crashes and power cuts.
  db.exec('PRAGMA journal_mode = WAL;')
  // SQLite does not check foreign keys unless asked to.
  db.exec('PRAGMA foreign_keys = ON;')
  // If the file is briefly locked (e.g. by antivirus), wait up to 5 s instead of failing.
  db.exec('PRAGMA busy_timeout = 5000;')
  db.exec('PRAGMA synchronous = NORMAL;')
  return db
}

export function getSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  return row.user_version
}

/**
 * Brings a database up to the latest schema version.
 * SQLite's built-in "user_version" number records which migrations have run.
 * Before upgrading an existing database we save a backup copy next to it.
 */
export function migrate(db: DatabaseSync, backupPath?: (fromVersion: number) => string): number {
  const current = getSchemaVersion(db)
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `This universe was saved by a newer version of Worldkeeper (database version ${current}). ` +
        'Please update Worldkeeper to open it.'
    )
  }
  if (current === LATEST_SCHEMA_VERSION) return current

  if (current > 0 && backupPath) {
    const target = backupPath(current)
    if (!existsSync(target)) {
      // VACUUM INTO writes a clean, complete copy of the database to a new file.
      db.prepare('VACUUM INTO ?').run(target)
    }
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue
    // Each migration runs inside a transaction: either all of it applies, or none of it.
    db.exec('BEGIN IMMEDIATE;')
    try {
      db.exec(migration.sql)
      db.exec(`PRAGMA user_version = ${migration.version};`)
      db.exec('COMMIT;')
    } catch (error) {
      db.exec('ROLLBACK;')
      throw new Error(
        `Could not upgrade the database (step ${migration.version}, ${migration.name}): ${String(error)}`
      )
    }
  }
  return getSchemaVersion(db)
}

export function getMeta(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value
}

export function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value)
}
