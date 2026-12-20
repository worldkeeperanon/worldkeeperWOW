import type { DatabaseSync } from 'node:sqlite'
import type { RelationshipWebView, WebLink, WebNode } from '@shared/types'
import { bondMood, moodOf } from '@shared/relationshipWeb'

/**
 * The relationship web (read-only): every character, the factions that have links,
 * every saved relationship memory, and, for one chosen chat, how the characters feel
 * about you (bonds). Nothing here changes the world.
 */
export function buildRelationshipWeb(
  db: DatabaseSync,
  chatId: string | null,
  portraitFor: (characterId: string) => string | null
): RelationshipWebView {
  const characters = db
    .prepare('SELECT id, name, summary, is_persona FROM characters WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE')
    .all() as Array<{ id: string; name: string; summary: string; is_persona: number }>
  const factions = db
    .prepare('SELECT id, name, summary FROM factions WHERE archived_at IS NULL')
    .all() as Array<{ id: string; name: string; summary: string }>
  const relationships = db
    .prepare(
      `SELECT id, source_type, source_id, target_type, target_id, relationship_type, description
         FROM relationships WHERE archived_at IS NULL ORDER BY created_at`
    )
    .all() as Array<{
    id: string
    source_type: string
    source_id: string
    target_type: string
    target_id: string
    relationship_type: string
    description: string
  }>

  const nodes = new Map<string, WebNode>()
  for (const c of characters)
    nodes.set(c.id, {
      id: c.id,
      kind: 'character',
      name: c.name,
      summary: c.summary,
      portraitUrl: portraitFor(c.id),
      isPersona: c.is_persona === 1
    })
  const factionById = new Map(factions.map((f) => [f.id, f]))
  const links: WebLink[] = []
  for (const r of relationships) {
    for (const [type, id] of [
      [r.source_type, r.source_id],
      [r.target_type, r.target_id]
    ] as const) {
      // Factions only appear when something links to them, so they do not crowd the page.
      if (type === 'faction' && !nodes.has(id)) {
        const f = factionById.get(id)
        if (f) nodes.set(id, { id, kind: 'faction', name: f.name, summary: f.summary, portraitUrl: null, isPersona: false })
      }
    }
    if (!nodes.has(r.source_id) || !nodes.has(r.target_id) || r.source_id === r.target_id) continue
    links.push({
      id: r.id,
      from: r.source_id,
      to: r.target_id,
      label: r.relationship_type,
      description: r.description,
      mood: moodOf(r.relationship_type, r.description)
    })
  }

  // Chats that have bonds, newest first, for the "Bonds from" picker.
  const chats = db
    .prepare(
      `SELECT c.id, c.title FROM conversations c
        WHERE c.archived_at IS NULL
          AND EXISTS (SELECT 1 FROM bonds b WHERE b.conversation_id = c.id AND b.superseded_by_id IS NULL AND b.archived_at IS NULL)
        ORDER BY c.updated_at DESC`
    )
    .all() as Array<{ id: string; title: string }>
  const chosen = chatId && chats.some((c) => c.id === chatId) ? chatId : null
  if (chosen) {
    const conv = db.prepare('SELECT user_name, persona_character_id FROM conversations WHERE id = ?').get(chosen) as {
      user_name: string
      persona_character_id: string | null
    }
    // You are your persona's dot when you play one, otherwise a "you" dot with your chat name.
    let youId = conv.persona_character_id && nodes.has(conv.persona_character_id) ? conv.persona_character_id : null
    if (!youId) {
      youId = 'you'
      nodes.set(youId, { id: youId, kind: 'you', name: conv.user_name || 'You', summary: '', portraitUrl: null, isPersona: true })
    }
    const bonds = db
      .prepare(
        `SELECT character_id, trust, affection, respect, feeling FROM bonds
          WHERE conversation_id = ? AND superseded_by_id IS NULL AND archived_at IS NULL`
      )
      .all(chosen) as Array<{ character_id: string; trust: number; affection: number; respect: number; feeling: string }>
    for (const b of bonds) {
      if (!nodes.has(b.character_id) || b.character_id === youId) continue
      const scores = { trust: b.trust, affection: b.affection, respect: b.respect }
      links.push({
        id: `bond:${b.character_id}`,
        from: b.character_id,
        to: youId,
        label: b.feeling.trim() || 'Bond with you',
        description: '',
        mood: bondMood(scores),
        bond: scores
      })
    }
  }
  return { nodes: [...nodes.values()], links, chats, chatId: chosen }
}
