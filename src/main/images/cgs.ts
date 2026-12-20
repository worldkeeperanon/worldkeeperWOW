import { promises as fs, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CgGalleryView, CgView, NewCg } from '@shared/types'
import { transaction } from '../chat/chatRepository'
import { checkImage, IMAGE_ID_PATTERN, worldImageUrl } from './imageFiles'
import type { OpenUniverseFiles } from './worldImages'

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

interface CgRow {
  id: string
  description: string
  prompt: string
  conversation_id: string | null
  message_id: string | null
  file: string
  bytes: number
  width: number
  height: number
  seed: number | null
  created_at: string
  deleted_at: string | null
  title: string | null
}

/** The longest description kept. */
export const CG_DESCRIPTION_MAX = 1000

/**
 * CGs: big pictures of moments in the story, made from a chat in visual novel mode
 * and kept in the universe's CG gallery. Files sit next to the other pictures in
 * Universes\<id>\images\ and are served through the same wk-image://world/ address.
 */
export class CgRepository {
  constructor(private readonly u: OpenUniverseFiles) {}

  private get folder(): string {
    return join(this.u.getFolder(), 'images')
  }

  /** Every CG, newest first, and the ones in Recently deleted. */
  gallery(): CgGalleryView {
    const rows = this.u
      .getDb()
      .prepare(
        `SELECT g.*, c.title AS title FROM cgs g LEFT JOIN conversations c ON c.id = g.conversation_id
          ORDER BY g.created_at DESC, g.rowid DESC`
      )
      .all() as unknown as CgRow[]
    return {
      cgs: rows.filter((r) => !r.deleted_at).map((r) => this.view(r)),
      deleted: rows
        .filter((r) => r.deleted_at)
        .sort((a, b) => (b.deleted_at ?? '').localeCompare(a.deleted_at ?? ''))
        .map((r) => this.view(r))
    }
  }

  get(id: string): CgView | null {
    const row = this.row(id)
    return row ? this.view(row) : null
  }

  /** Where a CG's file is on disk, or null if it is not one of this universe's. */
  filePath(id: string): string | null {
    if (!IMAGE_ID_PATTERN.test(id)) return null
    const row = this.u.getDb().prepare('SELECT file FROM cgs WHERE id = ?').get(id) as { file: string } | undefined
    return row ? join(this.folder, row.file) : null
  }

  /** Keeps a CG you confirmed. With a chat, that chat starts showing it. */
  async add(cg: NewCg): Promise<CgView> {
    const data = cg.data instanceof Uint8Array ? cg.data : new Uint8Array(cg.data as ArrayLike<number>)
    const type = checkImage('CG', data)
    const db = this.u.getDb()
    const conversationId = cg.conversationId && this.chatExists(cg.conversationId) ? cg.conversationId : null
    const id = randomUUID()
    const file = `${id}.${type.ext}`
    await fs.mkdir(this.folder, { recursive: true })
    await fs.writeFile(join(this.folder, file), data)
    try {
      transaction(db, () => {
        db.prepare(
          `INSERT INTO cgs (id, description, prompt, conversation_id, message_id, file, bytes, width, height, seed)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          cleanDescription(cg.description),
          cleanText(cg.prompt, 8000),
          conversationId,
          conversationId && typeof cg.messageId === 'string' ? cg.messageId : null,
          file,
          data.byteLength,
          whole(cg.width),
          whole(cg.height),
          Number.isInteger(cg.seed) ? cg.seed : null
        )
        if (conversationId) db.prepare('UPDATE conversations SET shown_cg_id = ? WHERE id = ?').run(id, conversationId)
      })
    } catch (error) {
      rmSync(join(this.folder, file), { force: true })
      throw error
    }
    return this.view(this.row(id)!)
  }

  setDescription(id: string, description: string): CgView {
    this.require(id, false)
    this.u.getDb().prepare('UPDATE cgs SET description = ? WHERE id = ?').run(cleanDescription(description), id)
    return this.view(this.row(id)!)
  }

  /** Moves a CG to Recently deleted. A chat showing it stops showing it. */
  delete(id: string): CgGalleryView {
    this.require(id, false)
    const db = this.u.getDb()
    transaction(db, () => {
      db.prepare(`UPDATE cgs SET deleted_at = ${NOW} WHERE id = ?`).run(id)
      db.prepare('UPDATE conversations SET shown_cg_id = NULL WHERE shown_cg_id = ?').run(id)
    })
    return this.gallery()
  }

  restore(id: string): CgGalleryView {
    this.require(id, true)
    this.u.getDb().prepare('UPDATE cgs SET deleted_at = NULL WHERE id = ?').run(id)
    return this.gallery()
  }

  /** Deletes a CG in Recently deleted forever, file included. */
  purge(id: string): CgGalleryView {
    const row = this.require(id, true)
    const db = this.u.getDb()
    transaction(db, () => {
      db.prepare('UPDATE conversations SET shown_cg_id = NULL WHERE shown_cg_id = ?').run(id)
      db.prepare('DELETE FROM cgs WHERE id = ?').run(id)
    })
    rmSync(join(this.folder, row.file), { force: true })
    return this.gallery()
  }

  /** The CG a chat is showing, or null. */
  shown(conversationId: string): CgView | null {
    const row = this.u.getDb().prepare('SELECT shown_cg_id AS id FROM conversations WHERE id = ?').get(conversationId) as
      | { id: string | null }
      | undefined
    if (!row) throw new Error('That chat no longer exists.')
    if (!row.id) return null
    const cg = this.row(row.id)
    return cg && !cg.deleted_at ? this.view(cg) : null
  }

  /** Shows a CG in a chat, or (null) dismisses the one it shows. */
  setShown(conversationId: string, id: string | null): CgView | null {
    if (!this.chatExists(conversationId)) throw new Error('That chat no longer exists.')
    if (id !== null) this.require(id, false)
    this.u.getDb().prepare('UPDATE conversations SET shown_cg_id = ? WHERE id = ?').run(id, conversationId)
    return this.shown(conversationId)
  }

  // ---------------------------------------------------------------- helpers

  private chatExists(conversationId: string): boolean {
    return !!this.u.getDb().prepare('SELECT 1 FROM conversations WHERE id = ?').get(conversationId)
  }

  private row(id: string): CgRow | undefined {
    if (typeof id !== 'string') return undefined
    return this.u
      .getDb()
      .prepare('SELECT g.*, c.title AS title FROM cgs g LEFT JOIN conversations c ON c.id = g.conversation_id WHERE g.id = ?')
      .get(id) as unknown as CgRow | undefined
  }

  private require(id: string, deleted: boolean): CgRow {
    const row = this.row(id)
    if (!row) throw new Error('That CG no longer exists.')
    if (deleted && !row.deleted_at) throw new Error('That CG is not in Recently deleted.')
    if (!deleted && row.deleted_at) throw new Error('That CG is in Recently deleted.')
    return row
  }

  private view(r: CgRow): CgView {
    return {
      id: r.id,
      url: worldImageUrl(this.u.getUniverseId(), r.id),
      description: r.description,
      prompt: r.prompt,
      conversationId: r.conversation_id,
      conversationTitle: r.conversation_id ? r.title : null,
      messageId: r.message_id,
      width: Number(r.width),
      height: Number(r.height),
      seed: r.seed === null ? null : Number(r.seed),
      createdAt: r.created_at,
      deletedAt: r.deleted_at
    }
  }
}

function cleanText(text: unknown, max: number): string {
  return typeof text === 'string' ? text.replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, max) : ''
}

function cleanDescription(text: unknown): string {
  return cleanText(text, CG_DESCRIPTION_MAX)
}

function whole(n: unknown): number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 10000 ? n : 0
}
