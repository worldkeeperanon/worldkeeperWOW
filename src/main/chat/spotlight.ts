import type { DatabaseSync } from 'node:sqlite'
import { answeredSoon, cleanSpotlight, parseSpotlight, spotlightView, type SpotlightCandidate, type SpotlightChoices, type SpotlightView } from '@shared/spotlight'

/**
 * The character spotlight for one chat (see shared/spotlight.ts): who has been away
 * from the story too long, and the short note that asks the narrator to bring them back.
 * Choices are saved on the chat (conversations.spotlight), so each story has its own.
 */
export class SpotlightRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  /**
   * Characters who can be in the spotlight: everyone in World memory who isn't removed
   * and isn't one of your personas. OCs are those with the "Original character" tag.
   */
  candidates(): SpotlightCandidate[] {
    const rows = this.getDb()
      .prepare(
        `SELECT id, name, aliases,
                CASE WHEN json_valid(details) AND json_extract(details, '$.original') IN (1, 'yes', 'true') THEN 1 ELSE 0 END AS oc
           FROM characters WHERE archived_at IS NULL AND COALESCE(is_persona, 0) = 0`
      )
      .all() as Array<{ id: string; name: string; aliases: string | null; oc: number }>
    return rows
      .filter((r) => r.name.trim())
      .map((r) => ({ id: r.id, name: r.name, aliases: parseAliases(r.aliases), isOriginal: Number(r.oc) === 1 }))
  }

  choices(conversationId: string): SpotlightChoices {
    const row = this.getDb().prepare('SELECT spotlight FROM conversations WHERE id = ?').get(conversationId) as { spotlight: string } | undefined
    if (!row) throw new Error('That chat no longer exists.')
    return parseSpotlight(row.spotlight)
  }

  setChoices(conversationId: string, choices: SpotlightChoices): SpotlightChoices {
    const clean = cleanSpotlight(choices ?? {})
    const done = this.getDb().prepare('UPDATE conversations SET spotlight = ? WHERE id = ?').run(JSON.stringify(clean), conversationId)
    if (Number(done.changes) === 0) throw new Error('That chat no longer exists.')
    return clean
  }

  /** The spotlight for a story whose messages (oldest first) are `messages`. */
  view(conversationId: string, messages: string[]): SpotlightView {
    return spotlightView(messages, this.candidates(), this.choices(conversationId))
  }

  /** After a reply: "bring back" requests for characters who appear in it are done. */
  afterReply(conversationId: string, reply: string): void {
    const choices = this.choices(conversationId)
    if (!choices.soon?.length) return
    const done = new Set(answeredSoon(choices, reply, this.candidates()))
    if (done.size) this.setChoices(conversationId, { ...choices, soon: choices.soon.filter((id) => !done.has(id)) })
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
