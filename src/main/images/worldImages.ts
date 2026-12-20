import { copyFileSync, existsSync, mkdirSync, promises as fs, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CharacterLora, CharacterPortrait, DeletedWorldImage, GalleryView, ImageKind, ImageUpload, ImageView } from '@shared/types'
import { transaction } from '../chat/chatRepository'
import { checkImage, cleanFileName, IMAGE_ID_PATTERN, worldImageUrl } from './imageFiles'
import type { LibraryImage } from './libraryImages'
import { cleanExpressionLabel } from '@shared/expressions'
import { cleanOutfitLabel } from '@shared/outfits'

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

interface ImageRow {
  id: string
  character_id: string
  kind: ImageKind
  label: string
  outfit: string
  file: string
  file_name: string
  bytes: number
  source_library_image_id: string | null
  created_at: string
  deleted_at: string | null
}

/** Where the open universe is: its id (for picture addresses) and its folder. */
export interface OpenUniverseFiles {
  getDb: () => DatabaseSync
  getUniverseId: () => string
  getFolder: () => string
}

/**
 * Pictures that belong to characters in the open universe: world characters and
 * your persona copies alike. Files live in Universes\<id>\images\<picture id>.<ext>, so a universe
 * folder carries its own pictures with it and never points at another universe.
 */
export class WorldImageRepository {
  constructor(private readonly u: OpenUniverseFiles) {}

  private get folder(): string {
    return join(this.u.getFolder(), 'images')
  }

  gallery(characterId: string): GalleryView {
    this.requireCharacter(characterId)
    const images = this.rows(characterId).map((r) => this.view(r))
    return { images, portraitId: this.portraitOf(characterId), lora: this.getLora(characterId) }
  }

  /** The portrait's address for a character, or null. Used by chats and pickers. */
  portraitUrl(characterId: string): string | null {
    const id = this.portraitOf(characterId)
    return id ? worldImageUrl(this.u.getUniverseId(), id) : null
  }

  /**
   * Every character in this universe who has a portrait, with their other names, so a
   * chat can put the right face beside "(Mira)". Removed characters are left out.
   */
  portraits(): CharacterPortrait[] {
    const rows = this.u
      .getDb()
      .prepare(
        `SELECT c.id, c.name, c.aliases, c.is_persona, c.portrait_image_id AS p FROM characters c
         JOIN images i ON i.id = c.portrait_image_id AND i.deleted_at IS NULL
         WHERE c.archived_at IS NULL ORDER BY c.name COLLATE NOCASE`
      )
      .all() as Array<{ id: string; name: string; aliases: string | null; is_persona: number | null; p: string }>
    const tagged = this.u
      .getDb()
      .prepare(
        `SELECT id, character_id, kind, label, outfit FROM images
         WHERE deleted_at IS NULL AND ((kind = 'expression' AND label <> '') OR outfit <> '') ORDER BY created_at, rowid`
      )
      .all() as Array<{ id: string; character_id: string; kind: string; label: string; outfit: string }>
    const expressionsOf = new Map<string, Array<{ label: string; url: string; outfit?: string }>>()
    const outfitsOf = new Map<string, Array<{ outfit: string; url: string }>>()
    const outfitById = new Map<string, string>()
    for (const t of tagged) {
      const url = worldImageUrl(this.u.getUniverseId(), t.id)
      outfitById.set(t.id, t.outfit)
      if (t.kind === 'expression' && t.label) {
        const list = expressionsOf.get(t.character_id) ?? []
        list.push(t.outfit ? { label: t.label, url, outfit: t.outfit } : { label: t.label, url })
        expressionsOf.set(t.character_id, list)
      } else {
        const list = outfitsOf.get(t.character_id) ?? []
        list.push({ outfit: t.outfit, url })
        outfitsOf.set(t.character_id, list)
      }
    }
    const loras = this.allLoras()
    return rows.map((r) => ({
      ...(loras.has(r.id) ? { lora: loras.get(r.id) } : {}),
      characterId: r.id,
      name: r.name,
      aliases: parseAliases(r.aliases),
      portraitUrl: worldImageUrl(this.u.getUniverseId(), r.p),
      isPersona: Number(r.is_persona) === 1,
      expressions: expressionsOf.get(r.id) ?? [],
      ...(outfitsOf.has(r.id) ? { outfitPictures: outfitsOf.get(r.id) } : {}),
      ...(outfitById.get(r.p) ? { portraitOutfit: outfitById.get(r.p) } : {})
    }))
  }

  /** Tags a picture with an expression ("angry"), or clears the tag with an empty label. */
  setExpression(characterId: string, imageId: string, label: string): GalleryView {
    this.requireImage(characterId, imageId, false)
    const clean = cleanExpressionLabel(label)
    this.u
      .getDb()
      .prepare('UPDATE images SET kind = ?, label = ? WHERE id = ?')
      .run(clean ? 'expression' : 'gallery', clean, imageId)
    return this.gallery(characterId)
  }

  /** Marks a picture with an outfit ("pajamas"), or clears it with an empty label. */
  setOutfit(characterId: string, imageId: string, outfit: string): GalleryView {
    this.requireImage(characterId, imageId, false)
    this.u.getDb().prepare('UPDATE images SET outfit = ? WHERE id = ?').run(cleanOutfitLabel(outfit), imageId)
    return this.gallery(characterId)
  }

  /** Where a picture's file is on disk, or null if it is not in this universe. */
  filePath(id: string): string | null {
    if (!IMAGE_ID_PATTERN.test(id)) return null
    const row = this.u.getDb().prepare('SELECT file FROM images WHERE id = ?').get(id) as { file: string } | undefined
    return row ? join(this.folder, row.file) : null
  }

  /** Checks and saves new pictures. Nothing is saved if any of them is not a usable picture. */
  async add(characterId: string, uploads: ImageUpload[]): Promise<GalleryView> {
    this.requireCharacter(characterId)
    const checked = uploads.map((u) => ({ upload: u, type: checkImage(u.name, u.data) }))
    await fs.mkdir(this.folder, { recursive: true })
    const saved: Array<{ id: string; file: string; name: string; bytes: number }> = []
    for (const { upload, type } of checked) {
      const id = randomUUID()
      const file = `${id}.${type.ext}`
      await fs.writeFile(join(this.folder, file), upload.data)
      saved.push({ id, file, name: cleanFileName(upload.name), bytes: upload.data.byteLength })
    }
    const db = this.u.getDb()
    transaction(db, () => {
      const insert = db.prepare(
        `INSERT INTO images (id, character_id, kind, file, file_name, bytes) VALUES (?, ?, 'gallery', ?, ?, ?)`
      )
      for (const s of saved) insert.run(s.id, characterId, s.file, s.name, s.bytes)
      if (!this.portraitOf(characterId) && saved.length) this.writePortrait(characterId, saved[0].id)
    })
    return this.gallery(characterId)
  }

  /**
   * Copies library pictures into this universe (used the first time a persona is
   * played here, and by "Copy new pictures from library"). Pictures this universe
   * already has a copy of, even a deleted one, are skipped. Returns how many were copied.
   */
  copyFromLibrary(characterId: string, images: Array<{ image: LibraryImage; path: string }>, libraryPortraitId: string | null): number {
    const db = this.u.getDb()
    const have = new Set(
      (db.prepare('SELECT source_library_image_id AS s FROM images WHERE character_id = ? AND s IS NOT NULL').all(characterId) as Array<{ s: string }>).map(
        (r) => r.s
      )
    )
    const wanted = images.filter((i) => !have.has(i.image.id) && existsSync(i.path))
    if (wanted.length === 0) return 0
    mkdirSync(this.folder, { recursive: true })
    const copied: Array<{ id: string; file: string; from: LibraryImage }> = []
    try {
      for (const { image, path } of wanted) {
        const id = randomUUID()
        const file = `${id}.${image.file.split('.').pop()}`
        copyFileSync(path, join(this.folder, file))
        copied.push({ id, file, from: image })
      }
      transaction(db, () => {
        const insert = db.prepare(
          `INSERT INTO images (id, character_id, kind, label, outfit, file, file_name, bytes, source_library_image_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const c of copied)
          insert.run(c.id, characterId, c.from.kind, c.from.label, c.from.outfit ?? '', c.file, c.from.fileName, c.from.bytes, c.from.id)
        if (!this.portraitOf(characterId)) {
          const portrait = copied.find((c) => c.from.id === libraryPortraitId) ?? copied[0]
          this.writePortrait(characterId, portrait.id)
        }
      })
    } catch (error) {
      // Leave no stray files behind if saving failed.
      for (const c of copied) rmSync(join(this.folder, c.file), { force: true })
      throw error
    }
    return copied.length
  }

  setPortrait(characterId: string, imageId: string | null): GalleryView {
    if (imageId) this.requireImage(characterId, imageId, false)
    transaction(this.u.getDb(), () => this.writePortrait(characterId, imageId))
    return this.gallery(characterId)
  }

  /** Moves a picture to Recently deleted. If it was the portrait, the next picture takes its place. */
  delete(characterId: string, imageId: string): GalleryView {
    this.requireImage(characterId, imageId, false)
    const db = this.u.getDb()
    transaction(db, () => {
      db.prepare(`UPDATE images SET deleted_at = ${NOW} WHERE id = ?`).run(imageId)
      if (this.storedPortrait(characterId) === imageId) this.writePortrait(characterId, this.rows(characterId)[0]?.id ?? null)
    })
    return this.gallery(characterId)
  }

  restore(characterId: string, imageId: string): GalleryView {
    this.requireImage(characterId, imageId, true)
    const db = this.u.getDb()
    transaction(db, () => {
      db.prepare('UPDATE images SET deleted_at = NULL WHERE id = ?').run(imageId)
      if (!this.portraitOf(characterId)) this.writePortrait(characterId, imageId)
    })
    return this.gallery(characterId)
  }

  /** Deletes a picture in Recently deleted forever, file included. */
  purge(characterId: string, imageId: string): void {
    const row = this.requireImage(characterId, imageId, true)
    const db = this.u.getDb()
    transaction(db, () => {
      if (this.storedPortrait(characterId) === imageId) this.writePortrait(characterId, null)
      db.prepare('DELETE FROM images WHERE id = ?').run(imageId)
    })
    rmSync(join(this.folder, row.file), { force: true })
  }

  /** Deleted pictures in this universe, with whose they are. */
  listDeleted(): DeletedWorldImage[] {
    const rows = this.u
      .getDb()
      .prepare(
        `SELECT i.*, c.name AS character_name FROM images i JOIN characters c ON c.id = i.character_id
         WHERE i.deleted_at IS NOT NULL ORDER BY i.deleted_at DESC`
      )
      .all() as unknown as Array<ImageRow & { character_name: string }>
    return rows.map((r) => ({ characterId: r.character_id, characterName: r.character_name, image: this.view(r) }))
  }

  // ---------------------------------------------------------------- helpers

  /** A character's LoRA for local pictures, or null. */
  getLora(characterId: string): CharacterLora | null {
    const row = this.u
      .getDb()
      .prepare('SELECT lora, strength, trigger FROM character_loras WHERE character_id = ?')
      .get(characterId) as { lora: string; strength: number; trigger: string } | undefined
    return row ? { name: row.lora, strength: Number(row.strength), trigger: row.trigger } : null
  }

  /** Sets or (with null) removes a character's LoRA. */
  setLora(characterId: string, lora: CharacterLora | null): GalleryView {
    this.requireCharacter(characterId)
    const db = this.u.getDb()
    if (lora)
      db.prepare(
        `INSERT INTO character_loras (character_id, lora, strength, trigger) VALUES (?, ?, ?, ?)
         ON CONFLICT(character_id) DO UPDATE SET lora = excluded.lora, strength = excluded.strength, trigger = excluded.trigger`
      ).run(characterId, lora.name, lora.strength, lora.trigger)
    else db.prepare('DELETE FROM character_loras WHERE character_id = ?').run(characterId)
    return this.gallery(characterId)
  }

  private allLoras(): Map<string, CharacterLora> {
    const rows = this.u.getDb().prepare('SELECT character_id, lora, strength, trigger FROM character_loras').all() as Array<{
      character_id: string
      lora: string
      strength: number
      trigger: string
    }>
    return new Map(rows.map((r) => [r.character_id, { name: r.lora, strength: Number(r.strength), trigger: r.trigger }]))
  }

  private rows(characterId: string): ImageRow[] {
    return this.u
      .getDb()
      .prepare('SELECT * FROM images WHERE character_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid')
      .all(characterId) as unknown as ImageRow[]
  }

  private storedPortrait(characterId: string): string | null {
    const row = this.u.getDb().prepare('SELECT portrait_image_id AS p FROM characters WHERE id = ?').get(characterId) as
      | { p: string | null }
      | undefined
    return row?.p ?? null
  }

  /** The portrait, unless that picture is in Recently deleted. */
  private portraitOf(characterId: string): string | null {
    const id = this.storedPortrait(characterId)
    if (!id) return null
    const row = this.u.getDb().prepare('SELECT deleted_at FROM images WHERE id = ?').get(id) as { deleted_at: string | null } | undefined
    return row && !row.deleted_at ? id : null
  }

  /** Changes the portrait and keeps the old version in the character's history. */
  private writePortrait(characterId: string, imageId: string | null): void {
    if (this.storedPortrait(characterId) === imageId) return
    const db = this.u.getDb()
    const before = db.prepare('SELECT * FROM characters WHERE id = ?').get(characterId)
    db.prepare(`UPDATE characters SET portrait_image_id = ?, updated_at = ${NOW} WHERE id = ?`).run(imageId, characterId)
    const after = db.prepare('SELECT * FROM characters WHERE id = ?').get(characterId)
    db.prepare(
      `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
       VALUES ('characters', ?, 'update', ?, ?, 'user')`
    ).run(characterId, JSON.stringify(before), JSON.stringify(after))
  }

  private requireCharacter(characterId: string): void {
    if (!this.u.getDb().prepare('SELECT 1 FROM characters WHERE id = ?').get(characterId))
      throw new Error('That character is no longer in this universe.')
  }

  private requireImage(characterId: string, imageId: string, deleted: boolean): ImageRow {
    const row = this.u.getDb().prepare('SELECT * FROM images WHERE id = ? AND character_id = ?').get(imageId, characterId) as
      | ImageRow
      | undefined
    if (!row) throw new Error('That picture no longer exists.')
    if (deleted && !row.deleted_at) throw new Error('That picture is not in Recently deleted.')
    if (!deleted && row.deleted_at) throw new Error('That picture is in Recently deleted.')
    return row
  }

  private view(r: ImageRow): ImageView {
    return {
      id: r.id,
      url: worldImageUrl(this.u.getUniverseId(), r.id),
      kind: r.kind,
      label: r.label,
      outfit: r.outfit ?? '',
      fileName: r.file_name,
      bytes: Number(r.bytes),
      createdAt: r.created_at,
      deletedAt: r.deleted_at
    }
  }
}

function parseAliases(json: string | null): string[] {
  try {
    const value = JSON.parse(json ?? '[]') as unknown
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : []
  } catch {
    return []
  }
}
