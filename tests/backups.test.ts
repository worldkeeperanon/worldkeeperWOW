import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { UniverseManager } from '../src/main/universes/universeManager'
import { BackupService, LIBRARY } from '../src/main/backups/backupService'

let root: string
let universes: UniverseManager
let backups: BackupService
let clock: number
let reloads: number

const universesRoot = () => join(root, 'Universes')
const backupRoot = () => join(root, 'Backups')

function makeService(extra: Partial<ConstructorParameters<typeof BackupService>[0]> = {}): BackupService {
  return new BackupService({
    universes,
    configFile: join(root, 'backups.json'),
    defaultFolder: backupRoot(),
    universesFolder: universesRoot(),
    library: {
      personasFile: join(root, 'personas.json'),
      imagesFolder: join(root, 'Images'),
      reload: async () => {
        reloads++
      }
    },
    // Each backup a second later, so folder names differ.
    now: () => new Date((clock += 1000)),
    ...extra
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-backup-test-'))
  universes = new UniverseManager(universesRoot())
  clock = new Date('2026-12-08T10:00:00Z').getTime()
  reloads = 0
  backups = makeService()
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

function addCharacter(name: string): void {
  universes
    .requireOpenDatabase()
    .prepare("INSERT INTO characters (id, name) VALUES (?, ?)")
    .run(`c-${name}`, name)
}

function characters(universeId: string): string[] {
  const db = new DatabaseSync(join(universesRoot(), universeId, 'world.db'))
  try {
    return (db.prepare('SELECT name FROM characters ORDER BY name').all() as Array<{ name: string }>).map((r) => r.name)
  } finally {
    db.close()
  }
}

function addPicture(universeId: string, file: string, contents = 'picture-bytes'): void {
  const folder = join(universesRoot(), universeId, 'images')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, file), contents)
}

async function newWorld(name = 'Tokyo Thornfield High') {
  const u = await universes.create({ name, description: 'A school for sorcerers' })
  await universes.open(u.id)
  return u
}

describe('backups', () => {
  it('backs up the open universe with its database and pictures', async () => {
    const u = await newWorld()
    addCharacter('Corvin')
    addPicture(u.id, 'p1.png')
    await backups.backupNow(u.id)

    const list = await backups.listBackups(u.id)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ kind: 'manual', name: 'Tokyo Thornfield High', pictures: 1 })
    const folder = join(backupRoot(), u.id, list[0].id)
    expect(readFileSync(join(folder, 'images', 'p1.png'), 'utf8')).toBe('picture-bytes')
    expect(existsSync(join(folder, 'universe.json'))).toBe(true)
    const db = new DatabaseSync(join(folder, 'world.db'), { readOnly: true })
    expect((db.prepare('SELECT name FROM characters').get() as { name: string }).name).toBe('Corvin')
    db.close()
  })

  it('skips automatic backups when nothing changed, and makes one when something did', async () => {
    const u = await newWorld()
    await backups.onOpened(u.id) // first backup of a world that has none
    expect(await backups.listBackups(u.id)).toHaveLength(1)
    await backups.autoBackup(u.id)
    expect(await backups.listBackups(u.id)).toHaveLength(1)
    addCharacter('Tobin')
    await backups.autoBackup(u.id)
    expect(await backups.listBackups(u.id)).toHaveLength(2)
    addPicture(u.id, 'new.png')
    await backups.autoBackup(u.id)
    expect(await backups.listBackups(u.id)).toHaveLength(3)
  })

  it('notices no change after the universe was closed and reopened', async () => {
    const u = await newWorld()
    addCharacter('Wren')
    await backups.autoBackup(u.id)
    universes.close()
    await universes.open(u.id)
    await backups.autoBackup(u.id)
    expect(await backups.listBackups(u.id)).toHaveLength(1)
  })

  it('keeps only the newest automatic backups, but never removes manual ones', async () => {
    await backups.saveSettings({ keep: 2 })
    const u = await newWorld()
    await backups.backupNow(u.id)
    for (const name of ['A', 'B', 'C', 'D']) {
      addCharacter(name)
      await backups.autoBackup(u.id)
    }
    const list = await backups.listBackups(u.id)
    expect(list.filter((b) => b.kind === 'auto')).toHaveLength(2)
    expect(list.filter((b) => b.kind === 'manual')).toHaveLength(1)
  })

  it('shares unchanged pictures between backups instead of copying them again', async () => {
    const u = await newWorld()
    addPicture(u.id, 'big.png', 'x'.repeat(5000))
    await backups.backupNow(u.id)
    addCharacter('Rosalind')
    await backups.backupNow(u.id)
    const [newer, older] = await backups.listBackups(u.id)
    const a = statSync(join(backupRoot(), u.id, newer.id, 'images', 'big.png'))
    const b = statSync(join(backupRoot(), u.id, older.id, 'images', 'big.png'))
    expect(a.ino).toBe(b.ino) // the same file on disk
    // Deleting the older backup leaves the newer one whole.
    await backups.deleteBackup(u.id, older.id)
    expect(readFileSync(join(backupRoot(), u.id, newer.id, 'images', 'big.png'), 'utf8')).toHaveLength(5000)
  })

  it('restores a backup over the open universe, after a "Before restore" backup, keeping newer pictures', async () => {
    const u = await newWorld()
    addCharacter('Corvin')
    addPicture(u.id, 'old.png')
    await backups.backupNow(u.id)
    const [saved] = await backups.listBackups(u.id)

    addCharacter('Morvane')
    addPicture(u.id, 'newer.png')
    rmSync(join(universesRoot(), u.id, 'images', 'old.png'))

    const result = await backups.restore(u.id, saved.id)
    expect(result).toEqual({ universeId: u.id, reopened: true })
    expect(universes.openUniverseId).toBe(u.id)
    const names = (universes.requireOpenDatabase().prepare('SELECT name FROM characters').all() as Array<{ name: string }>).map((r) => r.name)
    expect(names).toEqual(['Corvin'])
    expect(existsSync(join(universesRoot(), u.id, 'images', 'old.png'))).toBe(true)
    expect(existsSync(join(universesRoot(), u.id, 'images', 'newer.png'))).toBe(true)

    const kinds = (await backups.listBackups(u.id)).map((b) => b.kind)
    expect(kinds).toContain('before-restore')
    // ...and the "Before restore" backup holds Morvane, so the restore can be undone.
    const before = (await backups.listBackups(u.id)).find((b) => b.kind === 'before-restore')!
    await backups.restore(u.id, before.id)
    const again = (universes.requireOpenDatabase().prepare('SELECT name FROM characters ORDER BY name').all() as Array<{ name: string }>).map((r) => r.name)
    expect(again).toEqual(['Corvin', 'Morvane'])
  })

  it('brings back a deleted universe', async () => {
    const u = await newWorld()
    addCharacter('Garrick')
    await backups.backupBeforeDelete(u.id)
    await universes.delete(u.id)
    expect(await universes.list()).toHaveLength(0)

    const overview = await backups.overview()
    const group = overview.groups.find((g) => g.universeId === u.id)!
    expect(group).toMatchObject({ exists: false, name: 'Tokyo Thornfield High' })
    expect(group.backups[0].kind).toBe('before-delete')

    const result = await backups.restore(u.id, group.backups[0].id)
    expect(result.reopened).toBe(false)
    expect((await universes.list()).map((x) => x.id)).toEqual([u.id])
    expect(characters(u.id)).toEqual(['Garrick'])
  })

  it('restores a backup as a new universe with its own id', async () => {
    const u = await newWorld()
    addCharacter('Varek')
    addPicture(u.id, 'p.png')
    await backups.backupNow(u.id)
    const [saved] = await backups.listBackups(u.id)

    const result = await backups.restoreAsCopy(u.id, saved.id)
    expect(result.universeId).not.toBe(u.id)
    const list = await universes.list()
    expect(list).toHaveLength(2)
    const copy = list.find((x) => x.id === result.universeId)!
    expect(copy.name).toMatch(/^Tokyo Thornfield High \(copy from /)
    expect(characters(copy.id)).toEqual(['Varek'])
    expect(existsSync(join(universesRoot(), copy.id, 'images', 'p.png'))).toBe(true)
    // The copy opens as its own universe.
    await universes.open(copy.id)
    expect(universes.openUniverseId).toBe(copy.id)
  })

  it("refuses a backup from another universe or a damaged one", async () => {
    const a = await newWorld('A')
    await backups.backupNow(a.id)
    const [saved] = await backups.listBackups(a.id)
    const b = await newWorld('B')
    // Pretend A's backup sits in B's folder.
    const fake = join(backupRoot(), b.id, saved.id)
    mkdirSync(join(backupRoot(), b.id), { recursive: true })
    const { cpSync } = await import('node:fs')
    cpSync(join(backupRoot(), a.id, saved.id), fake, { recursive: true })
    const meta = JSON.parse(readFileSync(join(fake, 'backup.json'), 'utf8'))
    writeFileSync(join(fake, 'backup.json'), JSON.stringify({ ...meta, target: b.id }))
    await expect(backups.restore(b.id, saved.id)).rejects.toThrow(/different universe/)

    writeFileSync(join(backupRoot(), a.id, saved.id, 'world.db'), 'not a database at all, just text')
    await expect(backups.restore(a.id, saved.id)).rejects.toThrow()
    // Nothing was replaced.
    expect(universes.openUniverseId).toBe(b.id)
  })

  it('backs up and restores your personas and their pictures', async () => {
    writeFileSync(join(root, 'personas.json'), JSON.stringify({ personas: [{ id: 'p1', name: 'Sage' }] }))
    mkdirSync(join(root, 'Images'))
    writeFileSync(join(root, 'Images', 'images.json'), JSON.stringify({ images: [{ id: 'i1' }] }))
    writeFileSync(join(root, 'Images', 'i1.png'), 'portrait')
    const r = await backups.backupAll()
    expect(r.made).toBe(1)
    const [saved] = await backups.listBackups(LIBRARY)
    expect(saved.pictures).toBe(1)

    writeFileSync(join(root, 'personas.json'), JSON.stringify({ personas: [] }))
    writeFileSync(join(root, 'Images', 'images.json'), JSON.stringify({ images: [{ id: 'i2' }] }))
    writeFileSync(join(root, 'Images', 'i2.png'), 'another')
    rmSync(join(root, 'Images', 'i1.png'))

    await backups.restore(LIBRARY, saved.id)
    expect(JSON.parse(readFileSync(join(root, 'personas.json'), 'utf8')).personas[0].name).toBe('Sage')
    expect(readFileSync(join(root, 'Images', 'i1.png'), 'utf8')).toBe('portrait')
    expect(existsSync(join(root, 'Images', 'i2.png'))).toBe(true) // never deleted
    expect(reloads).toBe(1)
    expect((await backups.listBackups(LIBRARY)).map((b) => b.kind)).toContain('before-restore')
  })

  it('checks the backup folder setting', async () => {
    await expect(backups.saveSettings({ folder: join(universesRoot(), 'x') })).rejects.toThrow(/Universes/)
    await expect(backups.saveSettings({ folder: 'relative/path' })).rejects.toThrow(/full folder path/)
    await expect(backups.saveSettings({ keep: 0 })).rejects.toThrow()
    const other = join(root, 'Elsewhere')
    const saved = await backups.saveSettings({ folder: other, everyMinutes: 30 })
    expect(saved).toMatchObject({ folder: other, everyMinutes: 30 })
    const reloaded = makeService()
    await reloaded.load()
    expect(reloaded.folder).toBe(other)

    const u = await newWorld()
    await reloaded.backupNow(u.id)
    expect(readdirSync(join(other, u.id))).toHaveLength(1)
  })

  it('removes half-made backups left behind', async () => {
    const u = await newWorld()
    await backups.backupNow(u.id)
    mkdirSync(join(backupRoot(), u.id, '.incoming-leftover'))
    backups.start()
    backups.stop()
    await new Promise((r) => setTimeout(r, 50))
    expect(existsSync(join(backupRoot(), u.id, '.incoming-leftover'))).toBe(false)
  })
})
