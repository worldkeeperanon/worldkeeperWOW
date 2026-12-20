import { promises as fs, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { MapPlace, MapView, StoryWhere, WorldMapsView } from '@shared/types'
import { lastPlaceNamed } from '@shared/sceneBackground'
import { transaction, withDeletesAllowed } from '../chat/chatRepository'
import { checkImage, cleanFileName, IMAGE_ID_PATTERN, worldImageUrl } from '../images/imageFiles'
import type { OpenUniverseFiles } from '../images/worldImages'

interface MapRow {
  id: string
  name: string
  location_id: string | null
  file: string
  file_name: string
  bytes: number
  width: number
  height: number
  sort_order: number
  created_at: string
}

/** The biggest map picture accepted (maps can be large, detailed pictures). */
export const MAP_MAX_BYTES = 40 * 1024 * 1024

export interface NewMap {
  name: string
  data: Uint8Array
  fileName: string
  width: number
  height: number
  locationId: string | null
}

/**
 * World maps (see migration 23). Map pictures live in the universe's images folder
 * next to portraits and backgrounds, and are served through the same wk-image://world/
 * address. Pins put World memory places on a map.
 */
export class MapRepository {
  constructor(private readonly u: OpenUniverseFiles) {}

  private get folder(): string {
    return join(this.u.getFolder(), 'images')
  }

  /** Every map with its pins, and every place that could be pinned. */
  all(): WorldMapsView {
    const db = this.u.getDb()
    const rows = db.prepare('SELECT * FROM maps ORDER BY sort_order, created_at, rowid').all() as unknown as MapRow[]
    const places = (
      db
        .prepare(
          `SELECT l.id, l.name, l.location_type, l.summary, l.parent_location_id, l.background_id,
                  (SELECT deleted_at FROM backgrounds b WHERE b.id = l.background_id) AS bg_deleted
             FROM locations l WHERE l.archived_at IS NULL ORDER BY l.name COLLATE NOCASE`
        )
        .all() as Array<{
        id: string
        name: string
        location_type: string
        summary: string
        parent_location_id: string | null
        background_id: string | null
        bg_deleted: string | null
      }>
    ).map(
      (p): MapPlace => ({
        id: p.id,
        name: p.name,
        type: p.location_type,
        summary: p.summary,
        insideId: p.parent_location_id,
        backgroundUrl: p.background_id && !p.bg_deleted ? worldImageUrl(this.u.getUniverseId(), p.background_id) : null
      })
    )
    const names = new Map(places.map((p) => [p.id, p.name]))
    const mapOfPlace = new Map<string, string>()
    for (const r of rows) if (r.location_id && !mapOfPlace.has(r.location_id)) mapOfPlace.set(r.location_id, r.id)
    const pins = db
      .prepare('SELECT * FROM map_pins ORDER BY created_at, rowid')
      .all() as Array<{ id: string; map_id: string; location_id: string; x: number; y: number }>
    const maps: MapView[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      url: worldImageUrl(this.u.getUniverseId(), r.id),
      width: Number(r.width),
      height: Number(r.height),
      locationId: r.location_id && names.has(r.location_id) ? r.location_id : null,
      locationName: r.location_id ? (names.get(r.location_id) ?? null) : null,
      pins: pins
        .filter((p) => p.map_id === r.id && names.has(p.location_id))
        .map((p) => ({
          id: p.id,
          locationId: p.location_id,
          name: names.get(p.location_id) ?? '',
          x: p.x,
          y: p.y,
          innerMapId: (mapOfPlace.get(p.location_id) ?? null) === r.id ? null : (mapOfPlace.get(p.location_id) ?? null)
        }))
    }))
    return { maps, places }
  }

  /** Where a map's file is on disk, or null if it is not one of this universe's maps. */
  filePath(id: string): string | null {
    if (!IMAGE_ID_PATTERN.test(id)) return null
    const row = this.u.getDb().prepare('SELECT file FROM maps WHERE id = ?').get(id) as { file: string } | undefined
    return row ? join(this.folder, row.file) : null
  }

  async add(input: NewMap): Promise<{ view: WorldMapsView; id: string }> {
    if (!(input?.data instanceof Uint8Array) || input.data.byteLength === 0) throw new Error('Choose a map picture first.')
    if (input.data.byteLength > MAP_MAX_BYTES) throw new Error('That picture is too big for a map (40 MB at most).')
    const type = checkImage(input.fileName || 'map.png', input.data)
    if (input.locationId) this.requireLocation(input.locationId)
    await fs.mkdir(this.folder, { recursive: true })
    const id = randomUUID()
    const file = `${id}.${type.ext}`
    await fs.writeFile(join(this.folder, file), input.data)
    try {
      const db = this.u.getDb()
      const order = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM maps').get() as { n: number }).n
      db.prepare(
        `INSERT INTO maps (id, name, location_id, file, file_name, bytes, width, height, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        cleanName(input.name) || 'Map',
        input.locationId || null,
        file,
        cleanFileName(input.fileName || 'map.png'),
        input.data.byteLength,
        Math.max(0, Math.round(Number(input.width) || 0)),
        Math.max(0, Math.round(Number(input.height) || 0)),
        order
      )
    } catch (error) {
      rmSync(join(this.folder, file), { force: true })
      throw error
    }
    return { view: this.all(), id }
  }

  /** Renames a map, and changes which place it shows. */
  update(id: string, input: { name: string; locationId: string | null }): WorldMapsView {
    this.requireMap(id)
    if (input.locationId) this.requireLocation(input.locationId)
    const name = cleanName(input.name)
    if (!name) throw new Error('Give the map a name.')
    this.u.getDb().prepare('UPDATE maps SET name = ?, location_id = ? WHERE id = ?').run(name, input.locationId || null, id)
    return this.all()
  }

  /**
   * Deletes a map and its pins. The picture file goes to the Recycle Bin (through
   * `trash`), so it can still be got back from there.
   */
  async delete(id: string, trash: (path: string) => Promise<void>): Promise<WorldMapsView> {
    const row = this.requireMap(id)
    const db = this.u.getDb()
    withDeletesAllowed(db, () => {
      db.prepare('DELETE FROM map_pins WHERE map_id = ?').run(id)
      db.prepare('DELETE FROM maps WHERE id = ?').run(id)
    })
    try {
      await trash(join(this.folder, row.file))
    } catch {
      // Already gone, or the bin refused: the map is removed from the app either way.
    }
    return this.all()
  }

  /** Puts a place on a map, or moves its pin. x and y are 0..1. */
  pin(mapId: string, locationId: string, x: number, y: number): WorldMapsView {
    this.requireMap(mapId)
    this.requireLocation(locationId)
    const cx = clamp01(x)
    const cy = clamp01(y)
    const db = this.u.getDb()
    transaction(db, () => {
      db.prepare(
        `INSERT INTO map_pins (id, map_id, location_id, x, y) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(map_id, location_id) DO UPDATE SET x = excluded.x, y = excluded.y`
      ).run(randomUUID(), mapId, locationId, cx, cy)
    })
    return this.all()
  }

  unpin(mapId: string, locationId: string): WorldMapsView {
    this.u.getDb().prepare('DELETE FROM map_pins WHERE map_id = ? AND location_id = ?').run(mapId, locationId)
    return this.all()
  }

  /**
   * Where a chat's story is: the place named last, going back from the newest message
   * (the same rule visual novel backgrounds use), and the bigger places around it.
   */
  storyWhere(conversationId: string, texts: string[]): StoryWhere {
    const db = this.u.getDb()
    const rows = db
      .prepare('SELECT id, name, parent_location_id FROM locations WHERE archived_at IS NULL')
      .all() as Array<{ id: string; name: string; parent_location_id: string | null }>
    const places = rows.map((r) => ({ locationId: r.id, name: r.name, url: '', backgrounds: [] }))
    let found: string | null = null
    for (let i = texts.length - 1; i >= 0 && !found; i--) found = lastPlaceNamed(texts[i], places)?.locationId ?? null
    const parent = new Map(rows.map((r) => [r.id, r.parent_location_id]))
    const chain: string[] = []
    for (let id = found; id && !chain.includes(id); id = parent.get(id) ?? null) chain.push(id)
    return { conversationId, locationId: found, chain }
  }

  private requireMap(id: string): MapRow {
    const row = this.u.getDb().prepare('SELECT * FROM maps WHERE id = ?').get(id) as unknown as MapRow | undefined
    if (!row) throw new Error('That map no longer exists.')
    return row
  }

  private requireLocation(id: string): void {
    if (!this.u.getDb().prepare('SELECT id FROM locations WHERE id = ?').get(id)) throw new Error('That place is no longer in this universe.')
  }
}

function clamp01(n: number): number {
  const v = Number(n)
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5
}

function cleanName(name: unknown): string {
  return typeof name === 'string' ? name.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : ''
}
