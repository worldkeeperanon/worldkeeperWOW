import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { DiaryCharacter, DiaryEntryView } from '@shared/types'
import { mentionsName } from '@shared/relationshipWeb'

/**
 * Character diaries (migration 22): private journal entries, per chat and character.
 * Entries are only added or deleted, never changed.
 */
export class DiaryRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  /** A character's entries in one chat, newest first. */
  entries(conversationId: string, characterId: string): DiaryEntryView[] {
    const rows = this.getDb()
      .prepare(
        `SELECT d.*, c.name FROM diary_entries d JOIN characters c ON c.id = d.character_id
          WHERE d.conversation_id = ? AND d.character_id = ? ORDER BY d.created_at DESC, d.rowid DESC`
      )
      .all(conversationId, characterId) as unknown as DiaryRow[]
    return rows.map(toView)
  }

  latestFor(conversationId: string, characterId: string): DiaryEntryView | null {
    return this.entries(conversationId, characterId)[0] ?? null
  }

  add(conversationId: string, characterId: string, upToMessageId: string | null, content: string): DiaryEntryView {
    const id = randomUUID()
    const db = this.getDb()
    db.prepare(
      'INSERT INTO diary_entries (id, conversation_id, character_id, up_to_message_id, content) VALUES (?, ?, ?, ?, ?)'
    ).run(id, conversationId, characterId, upToMessageId, content)
    const row = db
      .prepare('SELECT d.*, c.name FROM diary_entries d JOIN characters c ON c.id = d.character_id WHERE d.id = ?')
      .get(id) as unknown as DiaryRow
    return toView(row)
  }

  /** Deletes one entry for good (you are asked first in the window). */
  remove(conversationId: string, id: string): void {
    this.getDb().prepare('DELETE FROM diary_entries WHERE id = ? AND conversation_id = ?').run(id, conversationId)
  }

  /**
   * Who can keep a diary in this chat: every character of the world except your
   * personas. Characters with a bond, an entry, or a mention in the story come first.
   */
  characters(conversationId: string, storyText: string, portraitFor: (id: string) => string | null): DiaryCharacter[] {
    const db = this.getDb()
    const rows = db
      .prepare('SELECT id, name, aliases FROM characters WHERE archived_at IS NULL AND is_persona = 0 ORDER BY name COLLATE NOCASE')
      .all() as Array<{ id: string; name: string; aliases: string }>
    const counts = new Map(
      (
        db
          .prepare('SELECT character_id, COUNT(*) AS n FROM diary_entries WHERE conversation_id = ? GROUP BY character_id')
          .all(conversationId) as Array<{ character_id: string; n: number }>
      ).map((r) => [r.character_id, r.n])
    )
    const bonded = new Set(
      (
        db
          .prepare('SELECT character_id FROM bonds WHERE conversation_id = ? AND superseded_by_id IS NULL AND archived_at IS NULL')
          .all(conversationId) as Array<{ character_id: string }>
      ).map((r) => r.character_id)
    )
    const list = rows.map((r) => {
      const names = [r.name, ...parseList(r.aliases)]
      return {
        characterId: r.id,
        name: r.name,
        portraitUrl: portraitFor(r.id),
        entries: counts.get(r.id) ?? 0,
        inStory: bonded.has(r.id) || names.some((n) => mentionsName(storyText, n))
      }
    })
    const rank = (c: DiaryCharacter) => (c.entries > 0 ? 0 : c.inStory ? 1 : 2)
    return list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  }

  /** What the diary prompt needs to know about the writer. */
  characterInfo(
    characterId: string,
    conversationId: string
  ): { name: string; summary: string; bond: { trust: number; affection: number; respect: number; feeling: string } | null; knows: string[] } | null {
    const db = this.getDb()
    const c = db.prepare('SELECT name, summary FROM characters WHERE id = ? AND archived_at IS NULL').get(characterId) as
      | { name: string; summary: string }
      | undefined
    if (!c) return null
    const bond = db
      .prepare(
        'SELECT trust, affection, respect, feeling FROM bonds WHERE conversation_id = ? AND character_id = ? AND superseded_by_id IS NULL AND archived_at IS NULL'
      )
      .get(conversationId, characterId) as { trust: number; affection: number; respect: number; feeling: string } | undefined
    const knows = (
      db
        .prepare(
          `SELECT belief FROM character_knowledge WHERE character_id = ? AND superseded_by_id IS NULL AND archived_at IS NULL
            ORDER BY created_at DESC LIMIT 8`
        )
        .all(characterId) as Array<{ belief: string }>
    ).map((k) => k.belief)
    return { name: c.name, summary: c.summary, bond: bond ? { ...bond } : null, knows }
  }
}

interface DiaryRow {
  id: string
  conversation_id: string
  character_id: string
  up_to_message_id: string | null
  content: string
  created_at: string
  name: string
}

function toView(r: DiaryRow): DiaryEntryView {
  return {
    id: r.id,
    characterId: r.character_id,
    characterName: r.name,
    content: r.content,
    upToMessageId: r.up_to_message_id,
    createdAt: r.created_at
  }
}

function parseList(json: string): string[] {
  try {
    const list = JSON.parse(json)
    return Array.isArray(list) ? list.filter((a): a is string => typeof a === 'string') : []
  } catch {
    return []
  }
}
