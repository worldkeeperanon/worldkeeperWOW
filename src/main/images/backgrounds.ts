import { promises as fs, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { BackgroundPin, BackgroundView, ImageUpload, LocationBackgrounds, ScenePlace } from '@shared/types'
import { IMAGE_BATCH_MAX } from '@shared/validation'
import { transaction } from '../chat/chatRepository'
import { checkImage, cleanFileName, IMAGE_ID_PATTERN, worldImageUrl } from './imageFiles'
import type { OpenUniverseFiles } from './worldImages'

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

interface BackgroundRow {
  id: string
  location_id: string
  label: string
  file: string
  file_name: string
  bytes: number
  created_at: string
  deleted_at: string | null
}

/**
 * Scene backgrounds: wide pictures of places in the open universe, shown behind
 * the characters in visual novel mode. Files sit next to the character pictures in
 * Universes\<id>\images\ and are served through the same wk-image://world/ address,
 * so a universe still carries everything it needs in its own folder.
 */
export class BackgroundRepository {
  constructor(private readonly u: OpenUniverseFiles) {}

  private get folder(): string {
    return join(this.u.getFolder(), 'images')
  }

  /** A place's backgrounds, main one and deleted ones included. */
  forLocation(locationId: string): LocationBackgrounds {
    const location = this.requireLocation(locationId)
    const rows = this.rows(locationId)
    return {
      locationId,
      name: location.name,
      backgrounds: rows.filter((r) => !r.deleted_at).map((r) => this.view(r)),
      mainId: this.mainOf(locationId),
      deleted: rows
        .filter((r) => r.deleted_at)
        .sort((a, b) => (b.deleted_at ?? '').localeCompare(a.deleted_at ?? ''))
        .map((r) => this.view(r))
    }
  }

  /** Name and description, for writing a NovelAI prompt. */
  locationText(locationId: string): { name: string; description: string } {
    const row = this.requireLocation(locationId)
    const description = [row.location_type, row.summary].map((t) => t.trim()).filter(Boolean).join('. ')
    return { name: row.name, description }
  }

  /** Every place (not removed) that has a background, for chats. */
  scenePlaces(): ScenePlace[] {
    const db = this.u.getDb()
    const places = db
      .prepare(`SELECT id, name, background_id FROM locations WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE`)
      .all() as Array<{ id: string; name: string; background_id: string | null }>
    const rows = db
      .prepare('SELECT id, location_id, label FROM backgrounds WHERE deleted_at IS NULL ORDER BY created_at, rowid')
      .all() as Array<{ id: string; location_id: string; label: string }>
    const byPlace = new Map<string, Array<{ id: string; url: string; label: string }>>()
    for (const r of rows) {
      const list = byPlace.get(r.location_id) ?? []
      list.push({ id: r.id, url: worldImageUrl(this.u.getUniverseId(), r.id), label: r.label })
      byPlace.set(r.location_id, list)
    }
    const result: ScenePlace[] = []
    for (const p of places) {
      const list = byPlace.get(p.id)
      if (!list?.length) continue
      const main = list.find((b) => b.id === p.background_id) ?? list[0]
      result.push({ locationId: p.id, name: p.name, url: main.url, backgrounds: list })
    }
    return result
  }

  /** Where a background's file is on disk, or null if it is not one of this universe's. */
  filePath(id: string): string | null {
    if (!IMAGE_ID_PATTERN.test(id)) return null
    const row = this.u.getDb().prepare('SELECT file FROM backgrounds WHERE id = ?').get(id) as { file: string } | undefined
    return row ? join(this.folder, row.file) : null
  }

  /** Checks and saves new backgrounds. Nothing is saved if any of them is not a usable picture. */
  async add(locationId: string, uploads: ImageUpload[], label = ''): Promise<{ view: LocationBackgrounds; added: string[] }> {
    this.requireLocation(locationId)
    if (!Array.isArray(uploads) || uploads.length === 0) return { view: this.forLocation(locationId), added: [] }
    if (uploads.length > IMAGE_BATCH_MAX) throw new Error(`Add at most ${IMAGE_BATCH_MAX} pictures at a time.`)
    const checked = uploads.map((u) => ({ upload: u, type: checkImage(u.name, u.data) }))
    await fs.mkdir(this.folder, { recursive: true })
    const saved: Array<{ id: string; file: string; name: string; bytes: number }> = []
    try {
      for (const { upload, type } of checked) {
        const id = randomUUID()
        const file = `${id}.${type.ext}`
        await fs.writeFile(join(this.folder, file), upload.data)
        saved.push({ id, file, name: cleanFileName(upload.name), bytes: upload.data.byteLength })
      }
      const db = this.u.getDb()
      transaction(db, () => {
        const insert = db.prepare(`INSERT INTO backgrounds (id, location_id, label, file, file_name, bytes) VALUES (?, ?, ?, ?, ?, ?)`)
        for (const s of saved) insert.run(s.id, locationId, cleanLabel(label), s.file, s.name, s.bytes)
        if (!this.mainOf(locationId)) this.writeMain(locationId, saved[0].id)
      })
    } catch (error) {
      for (const s of saved) rmSync(join(this.folder, s.file), { force: true })
      throw error
    }
    return { view: this.forLocation(locationId), added: saved.map((s) => s.id) }
  }

  setMain(locationId: string, id: string): LocationBackgrounds {
    this.requireBackground(locationId, id, false)
    transaction(this.u.getDb(), () => this.writeMain(locationId, id))
    return this.forLocation(locationId)
  }

  setLabel(locationId: string, id: string, label: string): LocationBackgrounds {
    this.requireBackground(locationId, id, false)
    this.u.getDb().prepare('UPDATE backgrounds SET label = ? WHERE id = ?').run(cleanLabel(label), id)
    return this.forLocation(locationId)
  }

  /** Moves a background to Deleted. If it was the main one, the next one takes its place. */
  delete(locationId: string, id: string): LocationBackgrounds {
    this.requireBackground(locationId, id, false)
    const db = this.u.getDb()
    transaction(db, () => {
      db.prepare(`UPDATE backgrounds SET deleted_at = ${NOW} WHERE id = ?`).run(id)
      if (this.storedMain(locationId) === id) {
        const next = this.rows(locationId).find((r) => !r.deleted_at)
        this.writeMain(locationId, next?.id ?? null)
      }
    })
    return this.forLocation(locationId)
  }

  restore(locationId: string, id: string): LocationBackgrounds {
    this.requireBackground(locationId, id, true)
    const db = this.u.getDb()
    transaction(db, () => {
      db.prepare('UPDATE backgrounds SET deleted_at = NULL WHERE id = ?').run(id)
      if (!this.mainOf(locationId)) this.writeMain(locationId, id)
    })
    return this.forLocation(locationId)
  }

  /** Deletes a background in Deleted forever, file included. */
  purge(locationId: string, id: string): LocationBackgrounds {
    const row = this.requireBackground(locationId, id, true)
    const db = this.u.getDb()
    transaction(db, () => {
      if (this.storedMain(locationId) === id) this.writeMain(locationId, null)
      db.prepare("UPDATE conversations SET background_pin = NULL WHERE background_pin = ?").run(id)
      db.prepare('DELETE FROM backgrounds WHERE id = ?').run(id)
    })
    rmSync(join(this.folder, row.file), { force: true })
    return this.forLocation(locationId)
  }

  /** A chat's own choice of background (see BackgroundPin). */
  pin(conversationId: string): BackgroundPin {
    const row = this.u.getDb().prepare('SELECT background_pin AS p FROM conversations WHERE id = ?').get(conversationId) as
      | { p: string | null }
      | undefined
    if (!row) throw new Error('That chat no longer exists.')
    return row.p
  }

  setPin(conversationId: string, pin: BackgroundPin): BackgroundPin {
    this.pin(conversationId)
    if (pin !== null && pin !== 'none') {
      const row = this.u.getDb().prepare('SELECT deleted_at FROM backgrounds WHERE id = ?').get(pin) as
        | { deleted_at: string | null }
        | undefined
      if (!row || row.deleted_at) throw new Error('That background no longer exists.')
    }
    this.u.getDb().prepare('UPDATE conversations SET background_pin = ? WHERE id = ?').run(pin, conversationId)
    return pin
  }

  // ---------------------------------------------------------------- helpers

  private rows(locationId: string): BackgroundRow[] {
    return this.u
      .getDb()
      .prepare('SELECT * FROM backgrounds WHERE location_id = ? ORDER BY created_at, rowid')
      .all(locationId) as unknown as BackgroundRow[]
  }

  private storedMain(locationId: string): string | null {
    const row = this.u.getDb().prepare('SELECT background_id AS b FROM locations WHERE id = ?').get(locationId) as
      | { b: string | null }
      | undefined
    return row?.b ?? null
  }

  /** The main background, unless it is in Deleted. */
  private mainOf(locationId: string): string | null {
    const id = this.storedMain(locationId)
    if (!id) return null
    const row = this.u.getDb().prepare('SELECT deleted_at FROM backgrounds WHERE id = ?').get(id) as { deleted_at: string | null } | undefined
    return row && !row.deleted_at ? id : null
  }

  /**
   * Changes the main background. This is a picture choice, not a change to what the
   * place IS, so it is not added to the location's version history (unlike its name
   * or summary) and does not change when the memory was last updated.
   */
  private writeMain(locationId: string, id: string | null): void {
    this.u.getDb().prepare('UPDATE locations SET background_id = ? WHERE id = ?').run(id, locationId)
  }

  private requireLocation(locationId: string): { name: string; location_type: string; summary: string } {
    const row = this.u.getDb().prepare('SELECT name, location_type, summary FROM locations WHERE id = ?').get(locationId) as
      | { name: string; location_type: string; summary: string }
      | undefined
    if (!row) throw new Error('That place is no longer in this universe.')
    return row
  }

  private requireBackground(locationId: string, id: string, deleted: boolean): BackgroundRow {
    const row = this.u.getDb().prepare('SELECT * FROM backgrounds WHERE id = ? AND location_id = ?').get(id, locationId) as
      | BackgroundRow
      | undefined
    if (!row) throw new Error('That background no longer exists.')
    if (deleted && !row.deleted_at) throw new Error('That background is not in Deleted.')
    if (!deleted && row.deleted_at) throw new Error('That background is in Deleted.')
    return row
  }

  private view(r: BackgroundRow): BackgroundView {
    return {
      id: r.id,
      url: worldImageUrl(this.u.getUniverseId(), r.id),
      label: r.label,
      fileName: r.file_name,
      bytes: Number(r.bytes),
      createdAt: r.created_at,
      deletedAt: r.deleted_at
    }
  }
}

function cleanLabel(label: unknown): string {
  return typeof label === 'string' ? label.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) : ''
}
