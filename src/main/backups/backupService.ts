import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  BackupEntry,
  BackupEvent,
  BackupGroup,
  BackupKind,
  BackupOverview,
  BackupRestoreResult,
  BackupRunResult,
  BackupSettings,
  UniverseConfig
} from '@shared/types'
import { NAME_MAX } from '@shared/validation'
import { LATEST_SCHEMA_VERSION } from '../database/migrations'
import { readJson, writeFileAtomic } from '../fileUtils'
import { CONFIG_FILE, DATABASE_FILE, type UniverseManager } from '../universes/universeManager'

/*
 * Backups of your worlds.
 *
 *   <backup folder>\                      by default %APPDATA%\Worldkeeper\Backups
 *     <universe id>\
 *       2026-12-08 14-30-05\              one folder per backup, a complete copy:
 *         backup.json                       what it is (kind, date, name, ...)
 *         universe.json                     the universe's name and description
 *         world.db                          the whole database (memories, chats, ...)
 *         images\                           every picture (portraits, backgrounds, CGs)
 *     library\
 *       2026-12-08 14-30-05\
 *         backup.json, personas.json, Images\   your personas and their pictures
 *
 * Every backup folder is complete on its own, so it can be copied anywhere or
 * restored by itself. To save space, a picture that the previous backup already
 * holds is "hard linked" instead of copied: Windows then keeps one copy of the
 * file on disk that both backup folders share. Deleting one backup folder never
 * harms the other. (On drives that can't do this, like some USB sticks, pictures
 * are simply copied.)
 *
 * Safety rules:
 *   - Restoring always makes a "Before restore" backup of the current state first.
 *   - Restoring never deletes pictures: ones that are only in the current universe stay.
 *   - A backup is checked (database intact, belongs to this universe, not from a
 *     newer Worldkeeper) before anything is replaced.
 */

export const LIBRARY = 'library'
const FORMAT_VERSION = 1
const META_FILE = 'backup.json'
const IMAGES = 'images'
const LIBRARY_IMAGES = 'Images'
const PERSONAS_FILE = 'personas.json'
const UNIVERSE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const BACKUP_ID = /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}( \(\d{1,3}\))?$/
const KINDS: BackupKind[] = ['auto', 'manual', 'before-restore', 'before-delete']

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = { automatic: true, everyMinutes: 15, keep: 10, folder: '' }
export const BACKUP_LIMITS = { everyMinutes: [5, 240], keep: [1, 100] } as const

/** What backup.json says. */
interface BackupMeta {
  formatVersion: number
  target: string
  kind: BackupKind
  createdAt: string
  name: string
  schemaVersion: number
  /** Changes whenever the world (or the persona library) changes, so unchanged ones can be skipped. */
  fingerprint: string
  sizeBytes: number
  pictures: number
}

interface FileItem {
  /** Path inside the folder, with / between parts. */
  rel: string
  size: number
}

export interface BackupServiceOptions {
  universes: UniverseManager
  /** backups.json, the settings file. */
  configFile: string
  defaultFolder: string
  /** %APPDATA%\Worldkeeper\Universes: backups may not go inside it. */
  universesFolder: string
  /** The persona library: personas.json and the Images folder, and how to reload them after a restore. */
  library: { personasFile: string; imagesFolder: string; reload: () => Promise<void> }
  /** How "Delete" removes a backup folder. In the app it goes to the Recycle Bin. */
  removeFolder?: (folder: string) => Promise<void>
  emit?: (event: BackupEvent) => void
  now?: () => Date
}

export class BackupService {
  private settings: BackupSettings = { ...DEFAULT_BACKUP_SETTINGS }
  /** Backups run one at a time, in order. */
  private queue: Promise<unknown> = Promise.resolve()
  private running = 0
  private timer: NodeJS.Timeout | null = null
  /** When the open universe was last checked for changes. */
  private lastCheck = new Map<string, number>()

  constructor(private readonly o: BackupServiceOptions) {}

  // ------------------------------------------------------------- settings

  async load(): Promise<void> {
    if (!existsSync(this.o.configFile)) return
    try {
      const raw = await readJson<Partial<BackupSettings>>(this.o.configFile)
      this.settings = cleanSettings({ ...DEFAULT_BACKUP_SETTINGS, ...raw })
    } catch (error) {
      console.warn('backups.json could not be read; using the default backup settings.', error)
    }
  }

  getSettings(): BackupSettings {
    return { ...this.settings }
  }

  /** The folder backups go to right now. */
  get folder(): string {
    return this.settings.folder || this.o.defaultFolder
  }

  async saveSettings(update: Partial<BackupSettings>): Promise<BackupSettings> {
    const next = { ...this.settings, ...update }
    checkRange('Check for changes every', next.everyMinutes, ...BACKUP_LIMITS.everyMinutes)
    checkRange('Automatic backups to keep', next.keep, ...BACKUP_LIMITS.keep)
    if (typeof next.automatic !== 'boolean') throw new Error('automatic must be true or false.')
    if (update.folder !== undefined && update.folder !== '') next.folder = await this.checkFolder(update.folder)
    this.settings = cleanSettings(next)
    await fs.mkdir(dirname(this.o.configFile), { recursive: true })
    await writeFileAtomic(this.o.configFile, JSON.stringify(this.settings, null, 2))
    return this.getSettings()
  }

  /** A folder is fine for backups when it is a real, writable folder outside the universes. */
  private async checkFolder(folder: string): Promise<string> {
    if (!isAbsolute(folder)) throw new Error('Please pick a full folder path, like E:\\Worldkeeper backups.')
    const full = resolve(folder)
    if (isInside(full, this.o.universesFolder) || isInside(this.o.universesFolder, full))
      throw new Error("Backups can't go inside the Universes folder (or hold it). Pick another folder.")
    await fs.mkdir(full, { recursive: true })
    const probe = join(full, `.worldkeeper-write-test-${randomUUID()}`)
    try {
      await fs.writeFile(probe, 'ok')
    } catch {
      throw new Error('Worldkeeper is not allowed to save files in that folder. Pick another one.')
    } finally {
      await fs.rm(probe, { force: true }).catch(() => undefined)
    }
    return full
  }

  // ------------------------------------------------------------ automatic

  /** Starts the timer that backs up the open universe every few minutes (when it changed). */
  start(): void {
    void this.cleanLeftovers()
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), 60_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async tick(): Promise<void> {
    const open = this.o.universes.openUniverseId
    if (!this.settings.automatic || !open) return
    const last = this.lastCheck.get(open) ?? 0
    if (Date.now() - last < this.settings.everyMinutes * 60_000) return
    await this.autoBackup(open)
  }

  /** Call after a universe was opened: it gets its first backup at once if it has none yet. */
  async onOpened(universeId: string): Promise<void> {
    this.lastCheck.set(universeId, Date.now())
    if (!this.settings.automatic) return
    if ((await this.listBackups(universeId)).length === 0) await this.autoBackup(universeId)
  }

  /** Call before a universe closes (switching universes, closing, quitting). */
  async beforeClose(universeId: string | null): Promise<void> {
    if (!universeId || !this.settings.automatic) return
    await this.autoBackup(universeId)
  }

  /** An automatic backup, only when something changed since the last one. Never throws. */
  async autoBackup(universeId: string): Promise<void> {
    this.lastCheck.set(universeId, Date.now())
    try {
      await this.enqueue(async () => {
        await this.backupUniverse(universeId, 'auto', true)
        await this.backupLibrary('auto', true)
      })
    } catch (error) {
      console.warn('Automatic backup failed:', error)
    }
  }

  /**
   * A "Before delete" backup, made just before a universe is deleted (unless
   * automatic backups are off). If it fails, the delete is stopped.
   */
  async backupBeforeDelete(universeId: string): Promise<void> {
    if (!this.settings.automatic) return
    try {
      await this.enqueue(() => this.backupUniverse(universeId, 'before-delete', false))
    } catch (error) {
      throw new Error(`Nothing was deleted, because the last backup could not be made: ${(error as Error).message}`)
    }
  }

  // --------------------------------------------------------------- manual

  /** "Back up now" for one universe (the persona library comes along when it changed). */
  async backupNow(universeId: string): Promise<BackupRunResult> {
    checkUniverseId(universeId)
    return this.enqueue(async () => {
      await this.backupUniverse(universeId, 'manual', false)
      await this.backupLibrary('auto', true)
      return { made: 1, unchanged: 0 }
    })
  }

  /** "Back up everything now": every universe and the persona library. */
  async backupAll(): Promise<BackupRunResult> {
    return this.enqueue(async () => {
      const result: BackupRunResult = { made: 0, unchanged: 0 }
      for (const u of await this.o.universes.list()) {
        await this.backupUniverse(u.id, 'manual', false)
        result.made++
      }
      if (await this.backupLibrary('manual', false)) result.made++
      return result
    })
  }

  // ------------------------------------------------------------- overview

  async overview(): Promise<BackupOverview> {
    const groups: BackupGroup[] = []
    const existing = await this.o.universes.list()
    const seen = new Set<string>()
    const open = this.o.universes.openUniverseId
    for (const u of existing) {
      seen.add(u.id)
      groups.push({ universeId: u.id, name: u.name, exists: true, isOpen: u.id === open, backups: await this.listBackups(u.id) })
    }
    // Backups of universes that were deleted can still be restored.
    const deleted: BackupGroup[] = []
    if (existsSync(this.folder)) {
      for (const entry of await fs.readdir(this.folder, { withFileTypes: true })) {
        if (!entry.isDirectory() || !UNIVERSE_ID.test(entry.name) || seen.has(entry.name)) continue
        const backups = await this.listBackups(entry.name)
        if (backups.length > 0) deleted.push({ universeId: entry.name, name: backups[0].name, exists: false, isOpen: false, backups })
      }
    }
    groups.sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    deleted.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    groups.push(...deleted)
    groups.push({ universeId: LIBRARY, name: 'Your personas', exists: true, isOpen: false, backups: await this.listBackups(LIBRARY) })
    return { settings: this.getSettings(), folder: this.folder, defaultFolder: this.o.defaultFolder, busy: this.running > 0, groups }
  }

  /** One universe's (or the library's) backups, newest first. */
  async listBackups(target: string): Promise<BackupEntry[]> {
    const folder = join(this.folder, target)
    if (!existsSync(folder)) return []
    const list: BackupEntry[] = []
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || !BACKUP_ID.test(entry.name)) continue
      const meta = await readMeta(join(folder, entry.name))
      if (!meta || meta.target !== target) continue
      list.push({ id: entry.name, kind: meta.kind, createdAt: meta.createdAt, name: meta.name, sizeBytes: meta.sizeBytes, pictures: meta.pictures })
    }
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  }

  // ------------------------------------------------------------- restoring

  /**
   * Puts a backup back in place of the current universe (or persona library).
   * A "Before restore" backup of the current state is made first. If the
   * universe was deleted, it comes back. The caller stops any AI work first.
   */
  async restore(target: string, backupId: string): Promise<BackupRestoreResult> {
    return this.enqueue(() => (target === LIBRARY ? this.restoreLibrary(backupId) : this.restoreUniverse(target, backupId)))
  }

  /** Makes a brand-new universe from a backup, leaving the current one untouched. */
  async restoreAsCopy(target: string, backupId: string): Promise<BackupRestoreResult> {
    checkUniverseId(target)
    return this.enqueue(async () => {
      const source = this.backupFolder(target, backupId)
      const meta = await requireMeta(source, target)
      const backupDb = join(source, DATABASE_FILE)
      checkBackupDatabase(backupDb, target)

      const id = randomUUID()
      const folder = this.o.universes.folderPath(id)
      await fs.mkdir(join(folder, IMAGES), { recursive: true })
      try {
        const dbPath = join(folder, DATABASE_FILE)
        await fs.copyFile(backupDb, dbPath)
        // The copy is a different universe now: stamp it with its own id.
        const db = new DatabaseSync(dbPath)
        try {
          db.prepare("INSERT INTO meta (key, value) VALUES ('universe_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(id)
        } finally {
          db.close()
        }
        await copyMissing(join(source, IMAGES), join(folder, IMAGES))
        const old = await readJson<UniverseConfig>(join(source, CONFIG_FILE)).catch(() => null)
        const now = this.now().toISOString()
        const suffix = ` (copy from ${shortDate(meta.createdAt)})`
        const config: UniverseConfig = {
          formatVersion: 1,
          id,
          name: (old?.name ?? meta.name).slice(0, NAME_MAX - suffix.length).trim() + suffix,
          description: old?.description ?? '',
          createdAt: now,
          updatedAt: now,
          lastOpenedAt: null,
          settings: old?.settings ?? {}
        }
        // universe.json last: until it exists, the library ignores the folder.
        await writeFileAtomic(join(folder, CONFIG_FILE), JSON.stringify(config, null, 2))
      } catch (error) {
        await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      this.emit({ type: 'done', universeId: id, kind: 'manual' })
      return { universeId: id, reopened: false }
    })
  }

  async deleteBackup(target: string, backupId: string): Promise<void> {
    const folder = this.backupFolder(target, backupId)
    if (!existsSync(join(folder, META_FILE))) throw new Error('That backup no longer exists.')
    await (this.o.removeFolder ?? ((p) => fs.rm(p, { recursive: true, force: true })))(folder)
  }

  async openFolderPath(): Promise<string> {
    await fs.mkdir(this.folder, { recursive: true })
    return this.folder
  }

  // ---------------------------------------------------------------- inside

  private async restoreUniverse(universeId: string, backupId: string): Promise<BackupRestoreResult> {
    checkUniverseId(universeId)
    const source = this.backupFolder(universeId, backupId)
    const meta = await requireMeta(source, universeId)
    const backupDb = join(source, DATABASE_FILE)
    checkBackupDatabase(backupDb, universeId)

    const universes = this.o.universes
    const folder = universes.folderPath(universeId)
    const configPath = join(folder, CONFIG_FILE)
    const exists = existsSync(configPath)
    // 1. Keep what is there now, so the restore itself can be undone.
    if (exists) await this.backupUniverse(universeId, 'before-restore', false)

    // 2. Close the universe: Windows can't replace an open database file.
    const wasOpen = universes.openUniverseId === universeId
    if (wasOpen) universes.close()

    await fs.mkdir(join(folder, IMAGES), { recursive: true })
    const dbPath = join(folder, DATABASE_FILE)
    const incoming = join(folder, 'world.db.restoring')
    const outgoing = join(folder, 'world.db.replaced')
    await fs.rm(incoming, { force: true })
    await fs.copyFile(backupDb, incoming)
    checkBackupDatabase(incoming, universeId)

    // 3. Swap the database files. The old -wal/-shm files must go too: they belong to
    //    the old database and SQLite would otherwise try to apply them to the new one.
    let movedOld = false
    try {
      if (existsSync(dbPath)) {
        await fs.rm(outgoing, { force: true })
        await renameWithRetry(dbPath, outgoing)
        movedOld = true
      }
      await fs.rm(`${dbPath}-wal`, { force: true })
      await fs.rm(`${dbPath}-shm`, { force: true })
      await renameWithRetry(incoming, dbPath)
    } catch (error) {
      if (movedOld && !existsSync(dbPath)) await renameWithRetry(outgoing, dbPath).catch(() => undefined)
      await fs.rm(incoming, { force: true }).catch(() => undefined)
      if (wasOpen) await universes.open(universeId).catch(() => undefined)
      throw new Error(`The backup could not be put in place, so nothing was changed: ${(error as Error).message}`)
    }
    await fs.rm(outgoing, { force: true }).catch(() => undefined)

    // 4. Pictures: bring back any the backup has. Pictures made since stay where they are.
    await copyMissing(join(source, IMAGES), join(folder, IMAGES))

    // 5. The name and description from the backup.
    const old = await readJson<UniverseConfig>(join(source, CONFIG_FILE)).catch(() => null)
    const current = exists ? await readJson<UniverseConfig>(configPath).catch(() => null) : null
    const now = this.now().toISOString()
    const config: UniverseConfig = {
      formatVersion: 1,
      id: universeId,
      name: old?.name ?? current?.name ?? meta.name,
      description: old?.description ?? current?.description ?? '',
      createdAt: old?.createdAt ?? current?.createdAt ?? now,
      updatedAt: now,
      lastOpenedAt: current?.lastOpenedAt ?? old?.lastOpenedAt ?? null,
      settings: old?.settings ?? current?.settings ?? {}
    }
    await writeFileAtomic(configPath, JSON.stringify(config, null, 2))

    if (wasOpen) await universes.open(universeId)
    this.emit({ type: 'done', universeId, kind: 'before-restore' })
    return { universeId, reopened: wasOpen }
  }

  private async restoreLibrary(backupId: string): Promise<BackupRestoreResult> {
    const source = this.backupFolder(LIBRARY, backupId)
    await requireMeta(source, LIBRARY)
    await this.backupLibrary('before-restore', false)

    const { personasFile, imagesFolder } = this.o.library
    if (existsSync(join(source, PERSONAS_FILE))) {
      JSON.parse(await fs.readFile(join(source, PERSONAS_FILE), 'utf8')) // refuse a damaged file
      await fs.mkdir(dirname(personasFile), { recursive: true })
      await writeFileAtomic(personasFile, await fs.readFile(join(source, PERSONAS_FILE), 'utf8'))
    }
    const sourceImages = join(source, LIBRARY_IMAGES)
    if (existsSync(join(sourceImages, 'images.json'))) {
      JSON.parse(await fs.readFile(join(sourceImages, 'images.json'), 'utf8'))
      await copyMissing(sourceImages, imagesFolder, (rel) => rel !== 'images.json')
      await writeFileAtomic(join(imagesFolder, 'images.json'), await fs.readFile(join(sourceImages, 'images.json'), 'utf8'))
    }
    await this.o.library.reload()
    this.emit({ type: 'done', universeId: LIBRARY, kind: 'before-restore' })
    return { universeId: LIBRARY, reopened: true }
  }

  /**
   * Backs up one universe. With `skipIfUnchanged`, nothing is saved when the world
   * is exactly as it was in the newest backup. Returns whether a backup was made.
   */
  private async backupUniverse(universeId: string, kind: BackupKind, skipIfUnchanged: boolean): Promise<boolean> {
    checkUniverseId(universeId)
    const universeFolder = this.o.universes.folderPath(universeId)
    const configPath = join(universeFolder, CONFIG_FILE)
    if (!existsSync(configPath)) throw new Error('That universe no longer exists.')
    const targetFolder = join(this.folder, universeId)
    await fs.mkdir(targetFolder, { recursive: true })
    const work = join(targetFolder, `.incoming-${randomUUID()}`)
    await fs.mkdir(work)
    try {
      // The database first, in one consistent snapshot.
      const schemaVersion = this.o.universes.snapshotDatabase(universeId, join(work, DATABASE_FILE))
      const config = await readJson<UniverseConfig>(configPath)
      const pictures = await listFiles(join(universeFolder, IMAGES))
      const fingerprint = sha256(
        [await hashFile(join(work, DATABASE_FILE)), config.name, config.description, ...pictures.map((p) => `${p.rel}:${p.size}`)].join('\n')
      )
      const previous = await this.newest(universeId)
      if (skipIfUnchanged && previous?.meta.fingerprint === fingerprint) {
        await fs.rm(work, { recursive: true, force: true })
        return false
      }
      await fs.copyFile(configPath, join(work, CONFIG_FILE))
      await fs.mkdir(join(work, IMAGES))
      await copyFiles(join(universeFolder, IMAGES), join(work, IMAGES), pictures, previous && join(previous.folder, IMAGES))
      const dbSize = (await fs.stat(join(work, DATABASE_FILE))).size
      const meta: BackupMeta = {
        formatVersion: FORMAT_VERSION,
        target: universeId,
        kind,
        createdAt: this.now().toISOString(),
        name: config.name,
        schemaVersion,
        fingerprint,
        sizeBytes: dbSize + pictures.reduce((n, p) => n + p.size, 0),
        pictures: pictures.length
      }
      await this.finish(work, targetFolder, meta)
    } catch (error) {
      await fs.rm(work, { recursive: true, force: true }).catch(() => undefined)
      this.emit({ type: 'failed', universeId, kind, message: (error as Error).message })
      throw error
    }
    await this.prune(universeId)
    this.emit({ type: 'done', universeId, kind })
    return true
  }

  /** Backs up your personas and their pictures. Returns whether a backup was made. */
  private async backupLibrary(kind: BackupKind, skipIfUnchanged: boolean): Promise<boolean> {
    const { personasFile, imagesFolder } = this.o.library
    const hasPersonas = existsSync(personasFile)
    const pictures = await listFiles(imagesFolder)
    if (!hasPersonas && pictures.length === 0) return false
    const fingerprint = sha256(
      [
        hasPersonas ? await hashFile(personasFile) : '-',
        existsSync(join(imagesFolder, 'images.json')) ? await hashFile(join(imagesFolder, 'images.json')) : '-',
        ...pictures.map((p) => `${p.rel}:${p.size}`)
      ].join('\n')
    )
    const previous = await this.newest(LIBRARY)
    if (skipIfUnchanged && previous?.meta.fingerprint === fingerprint) return false

    const targetFolder = join(this.folder, LIBRARY)
    await fs.mkdir(targetFolder, { recursive: true })
    const work = join(targetFolder, `.incoming-${randomUUID()}`)
    await fs.mkdir(join(work, LIBRARY_IMAGES), { recursive: true })
    try {
      let size = 0
      if (hasPersonas) {
        await fs.copyFile(personasFile, join(work, PERSONAS_FILE))
        size += (await fs.stat(personasFile)).size
      }
      await copyFiles(imagesFolder, join(work, LIBRARY_IMAGES), pictures, previous && join(previous.folder, LIBRARY_IMAGES))
      const meta: BackupMeta = {
        formatVersion: FORMAT_VERSION,
        target: LIBRARY,
        kind,
        createdAt: this.now().toISOString(),
        name: 'Your personas',
        schemaVersion: 0,
        fingerprint,
        sizeBytes: size + pictures.reduce((n, p) => n + p.size, 0),
        pictures: pictures.filter((p) => p.rel !== 'images.json').length
      }
      await this.finish(work, targetFolder, meta)
    } catch (error) {
      await fs.rm(work, { recursive: true, force: true }).catch(() => undefined)
      this.emit({ type: 'failed', universeId: LIBRARY, kind, message: (error as Error).message })
      throw error
    }
    await this.prune(LIBRARY)
    return true
  }

  /** Writes backup.json and gives the finished folder its real name (so half-made backups never show up). */
  private async finish(work: string, targetFolder: string, meta: BackupMeta): Promise<void> {
    await writeFileAtomic(join(work, META_FILE), JSON.stringify(meta, null, 2))
    const base = folderStamp(new Date(meta.createdAt))
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base} (${n})`
      const final = join(targetFolder, name)
      if (existsSync(final)) continue
      await renameWithRetry(work, final)
      return
    }
  }

  /** Keeps the newest automatic backups; the rest of the automatic ones are deleted. */
  private async prune(target: string): Promise<void> {
    const autos = (await this.listBackups(target)).filter((b) => b.kind === 'auto')
    for (const old of autos.slice(this.settings.keep))
      await fs.rm(join(this.folder, target, old.id), { recursive: true, force: true }).catch((e) => console.warn('Could not remove an old backup:', e))
  }

  private async newest(target: string): Promise<{ folder: string; meta: BackupMeta } | null> {
    const [latest] = await this.listBackups(target)
    if (!latest) return null
    const folder = join(this.folder, target, latest.id)
    const meta = await readMeta(folder)
    return meta ? { folder, meta } : null
  }

  private backupFolder(target: string, backupId: string): string {
    if (target !== LIBRARY) checkUniverseId(target)
    if (!BACKUP_ID.test(backupId)) throw new Error('Invalid backup.')
    return join(this.folder, target, backupId)
  }

  /** Removes half-made backups left behind if the app was closed in the middle of one. */
  private async cleanLeftovers(): Promise<void> {
    if (!existsSync(this.folder)) return
    try {
      for (const target of await fs.readdir(this.folder, { withFileTypes: true })) {
        if (!target.isDirectory() || (target.name !== LIBRARY && !UNIVERSE_ID.test(target.name))) continue
        for (const entry of await fs.readdir(join(this.folder, target.name), { withFileTypes: true }))
          if (entry.isDirectory() && entry.name.startsWith('.incoming-'))
            await fs.rm(join(this.folder, target.name, entry.name), { recursive: true, force: true })
      }
    } catch (error) {
      console.warn('Could not tidy the backup folder:', error)
    }
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    this.running++
    const run = this.queue.then(job, job)
    this.queue = run.catch(() => undefined).finally(() => this.running--)
    return run
  }

  private emit(event: BackupEvent): void {
    try {
      this.o.emit?.(event)
    } catch {
      // A closed window must never break a backup.
    }
  }

  private now(): Date {
    return this.o.now?.() ?? new Date()
  }
}

// ------------------------------------------------------------------ helpers

function cleanSettings(s: BackupSettings): BackupSettings {
  const clamp = (v: unknown, [min, max]: readonly [number, number], fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback
  return {
    automatic: typeof s.automatic === 'boolean' ? s.automatic : DEFAULT_BACKUP_SETTINGS.automatic,
    everyMinutes: clamp(s.everyMinutes, BACKUP_LIMITS.everyMinutes, DEFAULT_BACKUP_SETTINGS.everyMinutes),
    keep: clamp(s.keep, BACKUP_LIMITS.keep, DEFAULT_BACKUP_SETTINGS.keep),
    folder: typeof s.folder === 'string' && isAbsolute(s.folder) ? s.folder : ''
  }
}

function checkRange(label: string, value: number, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${label} must be between ${min} and ${max}.`)
}

function checkUniverseId(id: string): void {
  if (!UNIVERSE_ID.test(id)) throw new Error('Invalid universe id.')
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function readMeta(folder: string): Promise<BackupMeta | null> {
  try {
    const meta = await readJson<BackupMeta>(join(folder, META_FILE))
    if (typeof meta.target !== 'string' || !KINDS.includes(meta.kind) || typeof meta.createdAt !== 'string') return null
    return meta
  } catch {
    return null
  }
}

async function requireMeta(folder: string, target: string): Promise<BackupMeta> {
  const meta = await readMeta(folder)
  if (!meta || meta.target !== target) throw new Error('That backup no longer exists or is damaged.')
  if (meta.formatVersion > FORMAT_VERSION) throw new Error('That backup was made by a newer Worldkeeper. Please update first.')
  return meta
}

/** Refuses a backup database that is damaged, belongs to another universe, or is from a newer Worldkeeper. */
function checkBackupDatabase(file: string, universeId: string): void {
  if (!existsSync(file)) throw new Error('This backup has no database file.')
  let db: DatabaseSync
  try {
    db = new DatabaseSync(file, { readOnly: true })
  } catch (error) {
    throw new Error(`The backup's database can't be opened: ${(error as Error).message}`)
  }
  try {
    const check = db.prepare('PRAGMA quick_check').get() as Record<string, string>
    if (Object.values(check)[0] !== 'ok') throw new Error("The backup's database is damaged, so it was not restored.")
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (version > LATEST_SCHEMA_VERSION)
      throw new Error('That backup was made by a newer Worldkeeper. Please update Worldkeeper first.')
    const stamp = db.prepare("SELECT value FROM meta WHERE key = 'universe_id'").get() as { value: string } | undefined
    if (stamp && stamp.value !== universeId) throw new Error('That backup belongs to a different universe.')
  } finally {
    db.close()
  }
}

/** Every file in a folder and its subfolders (none when the folder is missing). Leftover .tmp files are skipped. */
async function listFiles(folder: string, prefix = ''): Promise<FileItem[]> {
  if (!existsSync(folder)) return []
  const items: FileItem[] = []
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const full = join(folder, entry.name)
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) items.push(...(await listFiles(full, rel)))
    else if (entry.isFile() && !entry.name.endsWith('.tmp')) items.push({ rel, size: (await fs.stat(full)).size })
  }
  return items.sort((a, b) => a.rel.localeCompare(b.rel))
}

/**
 * Copies files into a new backup. A file the previous backup already has (same
 * name and size; pictures are never changed after they are saved) is hard linked
 * to that copy instead, which takes no extra disk space.
 */
async function copyFiles(from: string, to: string, files: FileItem[], previous: string | null | undefined): Promise<void> {
  for (const file of files) {
    const src = join(from, ...file.rel.split('/'))
    const dest = join(to, ...file.rel.split('/'))
    await fs.mkdir(dirname(dest), { recursive: true })
    if (previous && file.rel !== 'images.json') {
      const old = join(previous, ...file.rel.split('/'))
      try {
        if ((await fs.stat(old)).size === file.size) {
          await fs.link(old, dest)
          continue
        }
      } catch {
        // No earlier copy, or this drive can't hard link: copy it instead.
      }
    }
    try {
      await fs.copyFile(src, dest)
    } catch (error) {
      // A picture deleted while the backup ran is simply not in this backup.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}

/** Copies files that are missing (or a different size) in `to`. Never deletes anything there. */
async function copyMissing(from: string, to: string, include: (rel: string) => boolean = () => true): Promise<void> {
  for (const file of await listFiles(from)) {
    if (!include(file.rel)) continue
    const dest = join(to, ...file.rel.split('/'))
    const current = await fs.stat(dest).catch(() => null)
    if (current && current.size === file.size) continue
    await fs.mkdir(dirname(dest), { recursive: true })
    await fs.copyFile(join(from, ...file.rel.split('/')), dest)
  }
}

function hashFile(file: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', fail)
      .on('end', () => done(hash.digest('hex')))
  })
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** Windows (antivirus, indexing) can briefly lock a file, so renames are retried. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt < 8 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await new Promise((r) => setTimeout(r, 100 * (attempt + 1)))
        continue
      }
      throw error
    }
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

/** A backup folder's name, in local time: "2026-12-08 14-30-05". */
function folderStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
}

function shortDate(iso: string): string {
  const d = new Date(iso)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${d.getDate()} ${months[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
