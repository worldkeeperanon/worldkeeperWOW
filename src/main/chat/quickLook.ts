import type { DatabaseSync } from 'node:sqlite'
import type { CharacterQuickLook } from '@shared/types'
import { matchCharacter } from '@shared/characterMatch'

/**
 * Character quick-look: who a speaker label in the story means, with what the world
 * knows about them and (in this chat) how they feel about you. Read-only.
 */
export function characterQuickLook(
  db: DatabaseSync,
  conversationId: string,
  speaker: string,
  portraitFor: (characterId: string) => string | null
): CharacterQuickLook | null {
  const rows = db
    .prepare('SELECT id, name, aliases, summary, is_persona FROM characters WHERE archived_at IS NULL')
    .all() as Array<{ id: string; name: string; aliases: string; summary: string; is_persona: number }>
  const characters = rows.map((r) => ({ ...r, aliases: parseList(r.aliases) }))
  const who = matchCharacter(speaker, characters)
  if (!who) return null
  const bond = db
    .prepare(
      'SELECT trust, affection, respect, feeling FROM bonds WHERE conversation_id = ? AND character_id = ? AND superseded_by_id IS NULL'
    )
    .get(conversationId, who.id) as { trust: number; affection: number; respect: number; feeling: string } | undefined
  return {
    characterId: who.id,
    name: who.name,
    aliases: who.aliases,
    summary: who.summary,
    isPersona: who.is_persona === 1,
    portraitUrl: portraitFor(who.id),
    bond: bond ? { trust: bond.trust, affection: bond.affection, respect: bond.respect, feeling: bond.feeling } : null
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
