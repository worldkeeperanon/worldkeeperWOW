import { randomUUID } from 'node:crypto'
import { promises as fs, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type {
  NewUniverseInput,
  OpenUniverseInfo,
  UniverseConfig,
  UniverseSummary,
  UpdateUniverseInput
} from '@shared/types'
import { validateUniverseFields } from '@shared/validation'
import { getMeta, migrate, openDatabase, setMeta } from '../database/connection'
import { FOUNDATION_TABLES } from '../database/migrations/001_foundation'
import { folderSize, readJson, writeFileAtomic } from '../fileUtils'

export const CONFIG_FILE = 'universe.json'
export const DATABASE_FILE = 'world.db'

// Universe ids are UUIDs. Checking the format stops a malformed id such as
// "..\\..\\Windows" from ever being turned into a folder path.
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** How a deleted universe folder is removed. In the app this sends it to the Recycle Bin. */
export type RemoveFolder = (folderPath: string) => Promise<void>

interface OpenUniverse {
  id: string
  db: DatabaseSync
}

/**
 * The UniverseManager is the only code that touches universe folders and databases.
 *
 * Isolation rule: at most ONE universe database is open at any time, and every
 * future world-data operation will go through `requireOpenDatabase()`. There is no
 * code path that can read one universe's database while another is open.
 */
/**
 * Which rows the overview counts: only what is in use, the same things World memory
 * and the chats list show. Removed memories, older versions of edited facts, facts
 * about someone removed, deleted chats and already reviewed suggestions are left out.
 */
const GONE = `(SELECT id FROM characters WHERE archived_at IS NOT NULL
               UNION ALL SELECT id FROM locations WHERE archived_at IS NOT NULL
               UNION ALL SELECT id FROM factions WHERE archived_at IS NOT NULL)`
const ACTIVE_WHERE: Record<(typeof FOUNDATION_TABLES)[number], string> = {
  characters: 'archived_at IS NULL',
  locations: 'archived_at IS NULL',
  factions: 'archived_at IS NULL',
  relationships: `archived_at IS NULL AND source_id NOT IN ${GONE} AND target_id NOT IN ${GONE}`,
  events: "archived_at IS NULL AND status = 'canon'",
  world_state: `archived_at IS NULL AND superseded_by_id IS NULL AND COALESCE(subject_id, '') NOT IN ${GONE}`,
  character_knowledge: `archived_at IS NULL AND superseded_by_id IS NULL AND character_id NOT IN ${GONE}`,
  conversations: 'archived_at IS NULL',
  messages: 'archived_at IS NULL AND conversation_id IN (SELECT id FROM conversations WHERE archived_at IS NULL)',
  memory_proposals: "status = 'pending'",
  lore_entries: 'archived_at IS NULL'
}

export class UniverseManager {
  private current: OpenUniverse | null = null

  constructor(
    private readonly universesRoot: string,
    private readonly removeFolder: RemoveFolder = (p) => fs.rm(p, { recursive: true, force: true })
  ) {}

  // ---------------------------------------------------------------- library

  async list(): Promise<UniverseSummary[]> {
    await fs.mkdir(this.universesRoot, { recursive: true })
    const entries = await fs.readdir(this.universesRoot, { withFileTypes: true })
    const summaries: UniverseSummary[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue
      try {
        summaries.push(await this.summarize(entry.name))
      } catch (error) {
        // A damaged or half-written folder should not break the whole library.
        console.warn(`Skipping unreadable universe folder ${entry.name}:`, error)
      }
    }
    // Most recently used first.
    return summaries.sort((a, b) =>
      (b.lastOpenedAt ?? b.updatedAt).localeCompare(a.lastOpenedAt ?? a.updatedAt)
    )
  }

  async create(input: NewUniverseInput): Promise<UniverseSummary> {
    const problem = validateUniverseFields(input.name, input.description)
    if (problem) throw new Error(problem)

    const id = randomUUID()
    const folder = this.folderFor(id)
    const now = new Date().toISOString()
    const config: UniverseConfig = {
      formatVersion: 1,
      id,
      name: input.name.trim(),
      description: input.description.trim(),
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null,
      settings: {}
    }

    await fs.mkdir(folder, { recursive: true })
    try {
      // 1. Create the universe's own database and build its tables.
      const db = openDatabase(join(folder, DATABASE_FILE))
      try {
        migrate(db)
        // Stamp the database with its universe id, so a database file can never
        // be mistaken for (or copied into) a different universe.
        setMeta(db, 'universe_id', id)
        setMeta(db, 'created_at', now)
      } finally {
        db.close()
      }
      // 2. Write the configuration file last: a folder without universe.json is
      //    treated as unfinished and ignored by the library.
      await writeFileAtomic(join(folder, CONFIG_FILE), JSON.stringify(config, null, 2))
    } catch (error) {
      // Creation failed partway: remove the half-made folder.
      await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    return this.summarize(id)
  }

  async update(input: UpdateUniverseInput): Promise<UniverseSummary> {
    const problem = validateUniverseFields(input.name, input.description)
    if (problem) throw new Error(problem)
    const config = await this.readConfig(input.id)
    config.name = input.name.trim()
    config.description = input.description.trim()
    config.updatedAt = new Date().toISOString()
    await this.writeConfig(config)
    return this.summarize(input.id)
  }

  async delete(id: string): Promise<void> {
    const folder = this.folderFor(id)
    if (!existsSync(join(folder, CONFIG_FILE))) throw new Error('That universe no longer exists.')
    // Windows will not let us remove a database file that is still open.
    if (this.current?.id === id) this.close()
    await this.removeFolder(folder)
  }

  // ------------------------------------------------------------ open / close

  async open(id: string): Promise<OpenUniverseInfo> {
    const config = await this.readConfig(id)
    const folder = this.folderFor(id)
    const dbPath = join(folder, DATABASE_FILE)
    if (!existsSync(dbPath)) throw new Error(`The database file for "${config.name}" is missing.`)

    // Opening a universe always closes the previous one first.
    this.close()

    const db = openDatabase(dbPath)
    try {
      const stampedId = getMeta(db, 'universe_id')
      if (stampedId && stampedId !== id) {
        throw new Error(
          'This database belongs to a different universe. It will not be opened, to keep universes separate.'
        )
      }
      migrate(db, (fromVersion) => join(folder, `world.backup-v${fromVersion}-${Date.now()}.db`))
      if (!stampedId) setMeta(db, 'universe_id', id)
    } catch (error) {
      db.close()
      throw error
    }
    this.current = { id, db }

    config.lastOpenedAt = new Date().toISOString()
    await this.writeConfig(config)
    return this.describeOpen()
  }

  close(): void {
    if (!this.current) return
    this.current.db.close()
    this.current = null
  }

  get openUniverseId(): string | null {
    return this.current?.id ?? null
  }

  async describeOpen(): Promise<OpenUniverseInfo> {
    const { id, db } = this.requireOpen()
    const summary = await this.summarize(id)
    const tableCounts: Record<string, number> = {}
    for (const table of FOUNDATION_TABLES) {
      // Table names come from our own fixed list, never from user input.
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${ACTIVE_WHERE[table]}`).get() as { n: number }
      tableCounts[table] = Number(row.n)
      // Right after characters: how many of them are tagged as original characters.
      if (table === 'characters') {
        const oc = db
          .prepare(`SELECT COUNT(*) AS n FROM characters WHERE ${ACTIVE_WHERE.characters} AND json_valid(details) AND json_extract(details, '$.original') = 1`)
          .get() as { n: number }
        tableCounts.original_characters = Number(oc.n)
      }
    }
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    return {
      ...summary,
      folderPath: this.folderFor(id),
      databasePath: join(this.folderFor(id), DATABASE_FILE),
      schemaVersion: version.user_version,
      tableCounts
    }
  }

  /**
   * Writes a complete, consistent copy of a universe's database to `target` (which
   * must not exist yet) and returns its database version. Used by backups.
   * VACUUM INTO reads one snapshot of the database, so a copy made while the
   * universe is open is never half-way through a change.
   */
  snapshotDatabase(id: string, target: string): number {
    const version = (db: DatabaseSync) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (this.current?.id === id) {
      this.current.db.prepare('VACUUM INTO ?').run(target)
      return version(this.current.db)
    }
    const dbPath = join(this.folderFor(id), DATABASE_FILE)
    if (!existsSync(dbPath)) throw new Error('The database file of this universe is missing.')
    const db = openDatabase(dbPath)
    try {
      db.prepare('VACUUM INTO ?').run(target)
      return version(db)
    } finally {
      db.close()
    }
  }

  /** A universe's folder (it may not exist yet, e.g. when a deleted universe is restored). */
  folderPath(id: string): string {
    return this.folderFor(id)
  }

  /** The open universe's folder (for files that belong to it, like pictures). */
  requireOpenFolder(): string {
    return this.folderFor(this.requireOpen().id)
  }

  /** The single doorway to world data for future features. */
  requireOpenDatabase(): DatabaseSync {
    return this.requireOpen().db
  }

  // ---------------------------------------------------------------- helpers

  private requireOpen(): OpenUniverse {
    if (!this.current) throw new Error('No universe is open.')
    return this.current
  }

  private folderFor(id: string): string {
    if (!ID_PATTERN.test(id)) throw new Error('Invalid universe id.')
    return join(this.universesRoot, id)
  }

  private async readConfig(id: string): Promise<UniverseConfig> {
    const file = join(this.folderFor(id), CONFIG_FILE)
    if (!existsSync(file)) throw new Error('That universe no longer exists.')
    const config = await readJson<UniverseConfig>(file)
    if (config.id !== id) throw new Error('universe.json does not match its folder.')
    return config
  }

  private async writeConfig(config: UniverseConfig): Promise<void> {
    await writeFileAtomic(
      join(this.folderFor(config.id), CONFIG_FILE),
      JSON.stringify(config, null, 2)
    )
  }

  private async summarize(id: string): Promise<UniverseSummary> {
    const config = await this.readConfig(id)
    return {
      id: config.id,
      name: config.name,
      description: config.description,
      createdAt: config.createdAt,
      updatedAt: config.updatedAt,
      lastOpenedAt: config.lastOpenedAt,
      sizeBytes: await folderSize(this.folderFor(id))
    }
  }
}
