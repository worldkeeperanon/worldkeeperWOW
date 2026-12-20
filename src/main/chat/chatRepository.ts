import { randomUUID } from 'node:crypto'
import { BondRepository } from '../bonds/bondRepository'
import { ClockRepository } from '../world/clockRepository'
import { RumourRepository } from '../world/rumourRepository'
import { REPLY_LENGTHS, type ReplyLength } from '@shared/replyLength'
import type { DatabaseSync } from 'node:sqlite'
import type {
  VersionView,
  CharacterCard,
  CharacterCardInput,
  ChatMode,
  ConversationSummary,
  ConversationView,
  GenerationMeta,
  MessageRole,
  MessageView,
  NarratorProfile,
  LibraryPersona,
  NewConversationInput,
  PersonaChoice,
  PersonaRef,
  PlayerUpdate
} from '@shared/types'
import { fillPlaceholders } from './promptBuilder'
import { MEMORY_TABLES } from '@shared/memoryFields'
import { DEFAULT_PRESET_ID, cleanGenreIds, findPreset } from '@shared/narratorPresets'
import {
  CHARACTER_NAME_MAX,
  CONVERSATION_TITLE_MAX,
  DIRECTOR_NOTE_MAX,
  NARRATOR_TEXT_MAX,
  PERSONA_MAX,
  USER_NAME_MAX
} from '@shared/validation'

/**
 * All reading and writing of chats and character cards.
 *
 * It never holds a database itself: it asks for the open universe's database every
 * time (`getDb`), which is UniverseManager.requireOpenDatabase(). So it can only
 * ever see the universe that is currently open.
 *
 * How the message tree works
 * --------------------------
 * Every message points at the message before it (parent_message_id). Normally that
 * makes a simple line. A reroll or an edit adds another message with the SAME parent,
 * so the tree forks. The conversation stores `active_leaf_id`, the newest message of
 * the branch on screen; walking parent links back from it gives the visible chat.
 */
export class ChatRepository {
  constructor(private readonly getDb: () => DatabaseSync) {}

  /**
   * Looks up a persona in your library (personas.json). Set by the app at start-up;
   * the repository itself never reads files.
   */
  findLibraryPersona: (id: string) => LibraryPersona | null = () => null

  /**
   * Called inside the copy's transaction when a library persona is first copied into
   * this universe, so its pictures can be copied too. Set by the app at start-up.
   */
  onPersonaCopied: (characterId: string, libraryId: string) => void = () => {}

  /** A character's portrait address in this universe, or null. Set by the app at start-up. */
  portraitFor: (characterId: string) => string | null = () => null

  // ------------------------------------------------------------ characters

  listCharacters(): CharacterCard[] {
    const rows = this.getDb()
      .prepare('SELECT * FROM characters WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE')
      .all() as unknown as CharacterRow[]
    return rows.map(toCard)
  }

  getCharacter(id: string): CharacterCard | null {
    const row = this.getDb().prepare('SELECT * FROM characters WHERE id = ?').get(id) as
      | CharacterRow
      | undefined
    return row ? toCard(row) : null
  }

  /**
   * Creates or updates a character card. Every change is also written to
   * record_history (a permanent before/after copy), so nothing is silently lost.
   */
  saveCharacter(input: CharacterCardInput): CharacterCard {
    const name = input.name.trim()
    if (!name) throw new Error('The character needs a name.')
    if (name.length > CHARACTER_NAME_MAX)
      throw new Error(`Character names can be at most ${CHARACTER_NAME_MAX} characters.`)

    const db = this.getDb()
    return transaction(db, () => {
      const existing = input.id ? this.getCharacter(input.id) : null
      if (input.id && !existing) throw new Error('That character no longer exists.')
      const id = existing?.id ?? randomUUID()

      // Keep any other details fields that later milestones may have added.
      const oldDetails = existing
        ? (JSON.parse(
            (db.prepare('SELECT details FROM characters WHERE id = ?').get(id) as { details: string })
              .details
          ) as Record<string, unknown>)
        : {}
      const details = JSON.stringify({
        ...oldDetails,
        personality: input.personality.trim(),
        scenario: input.scenario.trim(),
        greeting: input.greeting.trim(),
        exampleDialogue: input.exampleDialogue.trim()
      })

      if (existing) {
        db.prepare(
          `UPDATE characters SET name = ?, summary = ?, details = ?, updated_at = ${NOW} WHERE id = ?`
        ).run(name, input.description.trim(), details, id)
      } else {
        db.prepare('INSERT INTO characters (id, name, summary, details) VALUES (?, ?, ?, ?)').run(
          id,
          name,
          input.description.trim(),
          details
        )
      }
      const saved = this.getCharacter(id)!
      db.prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES ('characters', ?, ?, ?, ?, 'user')`
      ).run(
        id,
        existing ? 'update' : 'create',
        existing ? JSON.stringify(existing) : null,
        JSON.stringify(saved)
      )
      return saved
    })
  }

  // -------------------------------------------------------------- personas
  //
  // A persona is a character of your own. In a universe it is a row in `characters`
  // with is_persona = 1, copied from your library the first time you play it here.

  /**
   * Everything a persona picker should offer in the open universe: every library
   * persona (with its copy here, if it has one), plus copies whose library persona
   * was deleted. Copies show their name and description in THIS universe.
   */
  listPersonaChoices(library: LibraryPersona[]): PersonaChoice[] {
    const copies = this.getDb()
      .prepare('SELECT id, name, summary, persona_library_id, archived_at FROM characters WHERE is_persona = 1')
      .all() as unknown as Array<{ id: string; name: string; summary: string; persona_library_id: string | null; archived_at: string | null }>
    const byLibrary = new Map(copies.filter((c) => c.persona_library_id).map((c) => [c.persona_library_id!, c]))
    const known = new Set(library.map((p) => p.id))
    const out: PersonaChoice[] = library.map((p) => {
      const copy = byLibrary.get(p.id)
      // Not here yet, but someone with this name already is: playing it takes them over.
      const twin = copy ? undefined : this.linkableCharacter(p.name)
      if (twin)
        return {
          worldId: null,
          libraryId: p.id,
          name: twin.name,
          description: twin.summary,
          removed: false,
          portraitUrl: this.portraitFor(twin.id) ?? p.portraitUrl ?? null,
          linksTo: twin.name
        }
      return copy
        ? {
            worldId: copy.id,
            libraryId: p.id,
            name: copy.name,
            description: copy.summary,
            removed: copy.archived_at !== null,
            portraitUrl: this.portraitFor(copy.id)
          }
        : { worldId: null, libraryId: p.id, name: p.name, description: p.description, removed: false, portraitUrl: p.portraitUrl ?? null }
    })
    for (const c of copies)
      if (!c.persona_library_id || !known.has(c.persona_library_id))
        out.push({
          worldId: c.id,
          libraryId: null,
          name: c.name,
          description: c.summary,
          removed: c.archived_at !== null,
          portraitUrl: this.portraitFor(c.id)
        })
    return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }

  /**
   * Characters in this universe you could play instead (an imported lorebook character,
   * say), for "Characters in this world" in Play as. Not ones a library persona would
   * take over anyway, those are offered as that persona.
   */
  listCharacterChoices(library: LibraryPersona[]): PersonaChoice[] {
    const twins = new Set(library.map((p) => this.linkableCharacter(p.name)?.id).filter(Boolean))
    return this.playableCharacters()
      .filter((c) => !twins.has(c.id))
      .map((c) => ({
        worldId: null,
        libraryId: null,
        characterId: c.id,
        name: c.name,
        description: c.summary ?? '',
        removed: false,
        portraitUrl: this.portraitFor(c.id)
      }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }

  /** World characters who can become a persona: not removed, not one already, not an old chat's AI character. */
  private playableCharacters(): Array<{ id: string; name: string; aliases: string | null; summary: string }> {
    return this.getDb()
      .prepare(
        `SELECT id, name, aliases, summary FROM characters
         WHERE archived_at IS NULL AND COALESCE(is_persona, 0) = 0
           AND id NOT IN (SELECT character_id FROM conversations WHERE character_id IS NOT NULL)`
      )
      .all() as Array<{ id: string; name: string; aliases: string | null; summary: string }>
  }

  /**
   * Returns the id of the persona's copy in this universe, copying it from the
   * library first if this is the first time it is played here.
   */
  usePersona(ref: PersonaRef): string {
    const db = this.getDb()
    return transaction(db, () => {
      if (ref.worldId) {
        const row = db.prepare('SELECT id FROM characters WHERE id = ? AND is_persona = 1').get(ref.worldId)
        if (!row) throw new Error('That persona is no longer in this universe.')
        return ref.worldId
      }
      if (ref.characterId) {
        if (!this.playableCharacters().some((c) => c.id === ref.characterId))
          throw new Error('That character can no longer be played here.')
        return this.linkPersona(ref.characterId, null)
      }
      if (!ref.libraryId) throw new Error('Choose a persona.')
      const existing = db
        .prepare('SELECT id, archived_at FROM characters WHERE persona_library_id = ?')
        .get(ref.libraryId) as { id: string; archived_at: string | null } | undefined
      if (existing) {
        // Removed from World memory earlier: playing it again brings it back.
        if (existing.archived_at) this.writeCharacter(existing.id, { archived: false }, 'restore')
        return existing.id
      }
      const persona = this.findLibraryPersona(ref.libraryId)
      if (!persona) throw new Error('That persona is no longer in your library.')
      const twin = this.linkableCharacter(persona.name)
      if (twin) return this.linkPersona(twin.id, persona.id)
      this.refuseNameClash(persona.name, null)
      const id = randomUUID()
      db.prepare(
        'INSERT INTO characters (id, name, summary, is_persona, persona_library_id) VALUES (?, ?, ?, 1, ?)'
      ).run(id, persona.name, persona.description, persona.id)
      db.prepare(
        `INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt)
         VALUES (?, 'characters', ?, 'user', NULL, 'Your persona, copied from your library')`
      ).run(randomUUID(), id)
      db.prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES ('characters', ?, 'create', NULL, ?, 'user')`
      ).run(id, JSON.stringify(db.prepare('SELECT * FROM characters WHERE id = ?').get(id)))
      // Its pictures come too, into this universe's own folder.
      this.onPersonaCopied(id, persona.id)
      return id
    })
  }

  /**
   * The one world character a library persona called `name` would be: same name or
   * other name, not removed, not already a persona, and not the AI's character in an old
   * character-card chat. Null if there is none, or if more than one fits.
   */
  private linkableCharacter(name: string): { id: string; name: string; summary: string } | null {
    const wanted = name.trim().toLowerCase()
    if (!wanted) return null
    const rows = this.playableCharacters()
    const byName = rows.filter((r) => r.name.trim().toLowerCase() === wanted)
    const fits = byName.length
      ? byName
      : rows.filter((r) => {
          let aliases: unknown = []
          try {
            aliases = JSON.parse(r.aliases ?? '[]')
          } catch {
            // ignore damaged aliases
          }
          return Array.isArray(aliases) && aliases.some((a) => String(a).trim().toLowerCase() === wanted)
        })
    return fits.length === 1 ? { id: fits[0].id, name: fits[0].name, summary: fits[0].summary ?? '' } : null
  }

  /**
   * Makes an existing world character your persona (for example a character imported from a
   * lorebook, say). They keep their name, description, pictures, relationships and
   * history; from now on the narrator treats them as you. The change goes to
   * record_history like any other.
   */
  private linkPersona(characterId: string, libraryId: string | null): string {
    const db = this.getDb()
    const before = db.prepare('SELECT * FROM characters WHERE id = ?').get(characterId)
    db.prepare(`UPDATE characters SET is_persona = 1, persona_library_id = ?, updated_at = ${NOW} WHERE id = ?`).run(
      libraryId,
      characterId
    )
    db.prepare(
      `INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt)
       VALUES (?, 'characters', ?, 'user', NULL, 'Became your persona')`
    ).run(randomUUID(), characterId)
    db.prepare(
      `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
       VALUES ('characters', ?, 'update', ?, ?, 'user')`
    ).run(characterId, JSON.stringify(before), JSON.stringify(db.prepare('SELECT * FROM characters WHERE id = ?').get(characterId)))
    // Their own pictures stay. Library pictures only come along if they have none.
    if (libraryId && !db.prepare('SELECT 1 FROM images WHERE character_id = ? LIMIT 1').get(characterId))
      this.onPersonaCopied(characterId, libraryId)
    return characterId
  }

  /**
   * Changes the name and description of a persona's copy in this universe. The
   * library persona is not touched. The old version goes to record_history.
   */
  updateWorldPersona(id: string, name: string, description: string): void {
    const cleanName = cleanUserName(name)
    const cleanDescription = cleanPersona(description)
    const db = this.getDb()
    transaction(db, () => {
      const row = db.prepare('SELECT name, summary FROM characters WHERE id = ? AND is_persona = 1').get(id) as
        | { name: string; summary: string }
        | undefined
      if (!row) throw new Error('That persona is no longer in this universe.')
      if (row.name === cleanName && row.summary === cleanDescription) return
      if (row.name.toLowerCase() !== cleanName.toLowerCase()) this.refuseNameClash(cleanName, id)
      this.writeCharacter(id, { name: cleanName, summary: cleanDescription }, 'update')
    })
  }

  /**
   * Gives a persona back to the story: they become a normal character again, whom the
   * narrator plays (the "Give back" button on the Personas page). Refused while a story
   * still has you playing them. The library persona, if any, is not touched; playing it
   * again later makes a fresh copy, or takes this character over again.
   */
  releasePersona(id: string): void {
    const db = this.getDb()
    transaction(db, () => {
      const before = db.prepare('SELECT * FROM characters WHERE id = ? AND is_persona = 1').get(id) as
        | { name: string }
        | undefined
      if (!before) throw new Error('That persona is no longer in this universe.')
      const stories = db
        .prepare(`SELECT title FROM conversations WHERE persona_character_id = ? ORDER BY updated_at DESC`)
        .all(id) as Array<{ title: string }>
      if (stories.length) {
        const names = stories.slice(0, 3).map((s) => `"${s.title || 'New story'}"`).join(', ')
        const more = stories.length > 3 ? ` and ${stories.length - 3} more` : ''
        throw new Error(
          `You play ${before.name} in ${stories.length === 1 ? 'a story' : `${stories.length} stories`} here (${names}${more}). ` +
            `Switch to someone else in ${stories.length === 1 ? 'it' : 'them'} first (click your name in the chat header), or delete ${stories.length === 1 ? 'it' : 'them'} for good.`
        )
      }
      db.prepare(`UPDATE characters SET is_persona = 0, persona_library_id = NULL, updated_at = ${NOW} WHERE id = ?`).run(id)
      db.prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES ('characters', ?, 'update', ?, ?, 'user')`
      ).run(id, JSON.stringify(before), JSON.stringify(db.prepare('SELECT * FROM characters WHERE id = ?').get(id)))
    })
  }

  /** The copies of your personas in this universe (shown on the Personas page). */
  listWorldPersonas(library: LibraryPersona[]): PersonaChoice[] {
    return this.listPersonaChoices(library).filter((c) => c.worldId !== null)
  }

  private writeCharacter(
    id: string,
    change: { name?: string; summary?: string; archived?: boolean },
    changeType: 'update' | 'restore'
  ): void {
    const db = this.getDb()
    const before = db.prepare('SELECT * FROM characters WHERE id = ?').get(id)
    if (change.name !== undefined || change.summary !== undefined)
      db.prepare(
        `UPDATE characters SET name = COALESCE(?, name), summary = COALESCE(?, summary), updated_at = ${NOW} WHERE id = ?`
      ).run(change.name ?? null, change.summary ?? null, id)
    if (change.archived === false) db.prepare('UPDATE characters SET archived_at = NULL WHERE id = ?').run(id)
    const after = db.prepare('SELECT * FROM characters WHERE id = ?').get(id)
    db.prepare(
      `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
       VALUES ('characters', ?, ?, ?, ?, 'user')`
    ).run(id, changeType, JSON.stringify(before), JSON.stringify(after))
  }

  /** A persona cannot share its name with someone else who already lives in this world. */
  private refuseNameClash(name: string, exceptId: string | null): void {
    const wanted = name.trim().toLowerCase()
    const rows = this.getDb()
      .prepare('SELECT id, name, aliases FROM characters WHERE archived_at IS NULL')
      .all() as Array<{ id: string; name: string; aliases: string }>
    const clash = rows.find((r) => {
      if (r.id === exceptId) return false
      let aliases: unknown = []
      try {
        aliases = JSON.parse(r.aliases)
      } catch {
        // ignore damaged aliases
      }
      const names = [r.name, ...(Array.isArray(aliases) ? aliases : [])].map((n) => String(n).trim().toLowerCase())
      return names.includes(wanted)
    })
    if (clash)
      throw new Error(
        `A character called "${clash.name}" already lives in this universe. Give your persona a different name, or rename that character in World memory first.`
      )
  }

  // -------------------------------------------------------------- narrator

  /** The narrator of the open universe (one per universe). */
  getNarrator(): NarratorProfile {
    const row = this.getDb().prepare('SELECT * FROM narrator_profile WHERE id = 1').get() as
      | {
          premise: string
          style: string
          default_opening: string
          use_memories: number
          setting: string
          tone: string
          rules: string
          lore: string
          preset_id: string
          genre_ids: string
        }
      | undefined
    if (!row)
      return {
        presetId: DEFAULT_PRESET_ID,
        genreIds: [],
        style: '',
        premise: '',
        setting: '',
        tone: '',
        rules: '',
        lore: '',
        defaultOpening: '',
        useMemories: true
      }
    return {
      presetId: findPreset(row.preset_id).id,
      genreIds: cleanGenreIds(row.genre_ids),
      style: row.style,
      premise: row.premise,
      setting: row.setting,
      tone: row.tone,
      rules: row.rules,
      lore: row.lore,
      defaultOpening: row.default_opening,
      useMemories: Number(row.use_memories) === 1
    }
  }

  /** Saves the narrator. The previous version is kept in record_history. */
  saveNarrator(input: Partial<NarratorProfile>): NarratorProfile {
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
    const clean: NarratorProfile = {
      presetId: findPreset(input.presetId).id,
      genreIds: cleanGenreIds(input.genreIds),
      style: text(input.style),
      premise: text(input.premise),
      setting: text(input.setting),
      tone: text(input.tone),
      rules: text(input.rules),
      lore: text(input.lore),
      defaultOpening: text(input.defaultOpening),
      useMemories: input.useMemories === undefined ? true : Boolean(input.useMemories)
    }
    for (const [label, value] of [
      ['The overview', clean.premise],
      ['The setting', clean.setting],
      ['Tone & themes', clean.tone],
      ['Rules & powers', clean.rules],
      ['Key lore & history', clean.lore],
      ['Your own notes', clean.style],
      ['The opening scene', clean.defaultOpening]
    ] as const)
      if (value.length > NARRATOR_TEXT_MAX)
        throw new Error(`${label} can be at most ${NARRATOR_TEXT_MAX.toLocaleString('en')} characters.`)
    const db = this.getDb()
    return transaction(db, () => {
      const before = this.getNarrator()
      db.prepare(
        `UPDATE narrator_profile
            SET preset_id = ?, genre_ids = ?, style = ?, premise = ?, setting = ?, tone = ?, rules = ?, lore = ?,
                default_opening = ?, use_memories = ?, updated_at = ${NOW}
          WHERE id = 1`
      ).run(
        clean.presetId,
        clean.genreIds.join(','),
        clean.style,
        clean.premise,
        clean.setting,
        clean.tone,
        clean.rules,
        clean.lore,
        clean.defaultOpening,
        clean.useMemories ? 1 : 0
      )
      const after = this.getNarrator()
      db.prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES ('narrator_profile', '1', 'update', ?, ?, 'user')`
      ).run(JSON.stringify(before), JSON.stringify(after))
      return after
    })
  }

  // --------------------------------------------------------- conversations

  /** Chats in the list, or (with `deleted`) the chats in Recently deleted. */
  listConversations(deleted = false): ConversationSummary[] {
    const rows = this.getDb()
      .prepare(
        `SELECT c.id, c.title, c.mode, c.character_id, ch.name AS character_name, c.updated_at, c.archived_at,
                (SELECT COUNT(*) FROM messages m
                  WHERE m.conversation_id = c.id AND m.archived_at IS NULL) AS message_count
           FROM conversations c
           LEFT JOIN characters ch ON ch.id = c.character_id
          WHERE c.archived_at IS ${deleted ? 'NOT NULL' : 'NULL'}
          ORDER BY ${deleted ? 'c.archived_at' : 'c.updated_at'} DESC`
      )
      .all() as Array<{
      id: string
      title: string
      mode: ChatMode
      character_id: string | null
      character_name: string | null
      updated_at: string
      archived_at: string | null
      message_count: number
    }>
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      mode: r.mode,
      characterId: r.character_id,
      characterName: r.character_name,
      messageCount: Number(r.message_count),
      updatedAt: r.updated_at,
      deletedAt: r.archived_at
    }))
  }

  /**
   * Starts a narrator chat. The opening scene (this chat's, or else the universe's
   * default) becomes the first message, written as the narrator.
   */
  createConversation(input: NewConversationInput): ConversationView {
    const userName = cleanUserName(input.userName)
    const persona = cleanPersona(input.userPersona ?? '')
    const db = this.getDb()
    const id = transaction(db, () => {
      const title = (input.title.trim() || 'New story').slice(0, CONVERSATION_TITLE_MAX)
      const conversationId = randomUUID()
      // With a persona, the name and description belong to its copy in this universe.
      let personaId: string | null = null
      if (input.persona && (input.persona.worldId || input.persona.libraryId || input.persona.characterId)) {
        personaId = this.usePersona(input.persona)
        this.updateWorldPersona(personaId, userName, persona)
      }
      db.prepare(
        `INSERT INTO conversations (id, title, mode, user_name, user_persona, persona_character_id)
         VALUES (?, ?, 'narrator', ?, ?, ?)`
      ).run(conversationId, title, userName, personaId ? '' : persona, personaId)
      const opening = (input.openingScene ?? '').trim() || this.getNarrator().defaultOpening
      if (opening) {
        const text = fillPlaceholders(opening, 'Narrator', userName)
        this.addMessage(conversationId, null, 'assistant', text, null)
      }
      return conversationId
    })
    return this.getConversation(id)
  }

  /**
   * Starts an old-style chat with one character card. New chats in the app are
   * always narrator chats; this is kept for the tests and for older code paths,
   * and the UI no longer offers it.
   */
  createCharacterConversation(input: {
    title: string
    userName: string
    characterId?: string
    newCharacter?: CharacterCardInput
  }): ConversationView {
    const userName = cleanUserName(input.userName)
    const db = this.getDb()
    const id = transaction(db, () => {
      let character: CharacterCard | null = null
      if (input.newCharacter) character = this.saveCharacter(input.newCharacter)
      else if (input.characterId) character = this.getCharacter(input.characterId)
      if (!character) throw new Error('Choose a character for the AI to play.')

      const title = (input.title.trim() || `Chat with ${character.name}`).slice(0, CONVERSATION_TITLE_MAX)
      const conversationId = randomUUID()
      db.prepare(
        "INSERT INTO conversations (id, title, mode, character_id, user_name) VALUES (?, ?, 'character', ?, ?)"
      ).run(conversationId, title, character.id, userName)

      // The greeting becomes the first message, spoken by the character.
      if (character.greeting) {
        const greeting = fillPlaceholders(character.greeting, character.name, userName)
        this.addMessage(conversationId, null, 'assistant', greeting, null)
      }
      return conversationId
    })
    return this.getConversation(id)
  }

  /**
   * Changes who you play in a chat: another persona, or a name just for this chat.
   * Your earlier messages keep the name of whoever wrote them. With a persona, a
   * changed name or description is saved to its copy in this universe. The old
   * values go to record_history.
   */
  updatePlayer(id: string, update: PlayerUpdate): ConversationView {
    const userName = cleanUserName(update.userName)
    const persona = cleanPersona(update.userPersona ?? '')
    const db = this.getDb()
    transaction(db, () => {
      const before = this.requireConversation(id)
      const beforeView = this.getConversation(id)
      let personaId: string | null = null
      if (update.persona && (update.persona.worldId || update.persona.libraryId || update.persona.characterId)) {
        personaId = this.usePersona(update.persona)
        this.updateWorldPersona(personaId, userName, persona)
        db.prepare(`UPDATE conversations SET persona_character_id = ?, updated_at = ${NOW} WHERE id = ?`).run(personaId, id)
      } else {
        db.prepare(
          `UPDATE conversations SET persona_character_id = NULL, user_name = ?, user_persona = ?, updated_at = ${NOW} WHERE id = ?`
        ).run(userName, persona, id)
      }
      db.prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES ('conversations', ?, 'update', ?, ?, 'user')`
      ).run(
        id,
        JSON.stringify({
          userName: beforeView.userName,
          userPersona: beforeView.userPersona,
          personaId: before.persona_character_id,
          ownName: before.user_name,
          ownPersona: before.user_persona
        }),
        JSON.stringify({ userName, userPersona: persona, personaId })
      )
    })
    return this.getConversation(id)
  }

  renameConversation(id: string, title: string): void {
    const clean = title.trim()
    if (!clean) throw new Error('The chat needs a title.')
    if (clean.length > CONVERSATION_TITLE_MAX)
      throw new Error(`Titles can be at most ${CONVERSATION_TITLE_MAX} characters.`)
    this.requireConversation(id)
    this.getDb()
      .prepare(`UPDATE conversations SET title = ?, updated_at = ${NOW} WHERE id = ?`)
      .run(clean, id)
  }

  /** Moves a chat to Recently deleted. Nothing is removed yet, so it can be restored. */
  deleteConversation(id: string): void {
    this.requireConversation(id)
    this.getDb().prepare(`UPDATE conversations SET archived_at = ${NOW} WHERE id = ?`).run(id)
  }

  /** Brings a chat back from Recently deleted. */
  restoreConversation(id: string): void {
    const result = this.getDb()
      .prepare('UPDATE conversations SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL')
      .run(id)
    if (Number(result.changes) === 0) throw new Error('That chat is not in Recently deleted.')
  }

  /** Permanently removes a chat that is in Recently deleted, with all its messages. */
  purgeConversation(id: string): void {
    const db = this.getDb()
    const row = db.prepare('SELECT id FROM conversations WHERE id = ? AND archived_at IS NOT NULL').get(id)
    if (!row) throw new Error('Only chats in Recently deleted can be deleted forever.')
    const messageIds = (
      db.prepare('SELECT id FROM messages WHERE conversation_id = ?').all(id) as Array<{ id: string }>
    ).map((r) => r.id)
    this.refuseIfReferenced(messageIds, id)
    withDeletesAllowed(db, () => {
      this.detachSuggestions(messageIds, id)
      // The chat's bonds go with it. Approved bond suggestions stay in the review
      // history, but no longer point at the deleted chat.
      new BondRepository(this.getDb).deleteForChat(id)
      // So do its clock and its own rumours (rumours told everywhere stay).
      new ClockRepository(this.getDb).deleteForChat(id)
      new RumourRepository(this.getDb).deleteForChat(id)
      db.prepare(
        "UPDATE memory_proposals SET source_conversation_id = NULL, source_message_id = NULL WHERE kind IN ('bond', 'time', 'rumour') AND source_conversation_id = ?"
      ).run(id)
      db.prepare('UPDATE conversations SET active_leaf_id = NULL WHERE id = ?').run(id)
      // CGs are memories of the universe: they stay in the CG gallery, without the link to this chat.
      db.prepare('UPDATE cgs SET conversation_id = NULL, message_id = NULL WHERE conversation_id = ?').run(id)
      db.prepare('DELETE FROM context_summaries WHERE conversation_id = ?').run(id)
      // Checkpoints and routes belong to the chat: they go with it.
      db.prepare('UPDATE conversations SET route_id = NULL WHERE id = ?').run(id)
      db.prepare('DELETE FROM checkpoints WHERE conversation_id = ?').run(id)
      db.prepare('DELETE FROM story_routes WHERE conversation_id = ?').run(id)
      db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id)
      db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
    })
  }

  getConversation(id: string): ConversationView {
    const conv = this.requireConversation(id)
    const player = this.playerOf(conv)
    return {
      id: conv.id,
      title: conv.title,
      mode: conv.mode,
      userName: player.name,
      userPersona: player.description,
      personaId: conv.persona_character_id,
      personaPortrait: conv.persona_character_id ? this.portraitFor(conv.persona_character_id) : null,
      character: conv.character_id ? this.getCharacter(conv.character_id) : null,
      directorNote: conv.director_note ?? '',
      replyLength: REPLY_LENGTHS.includes(conv.reply_length) ? conv.reply_length : 'normal',
      messages: this.visiblePath(conv)
    }
  }

  /** Your steering note for the narrator in this chat (empty = none). */
  setDirectorNote(id: string, note: string): ConversationView {
    const clean = String(note ?? '').trim()
    if (clean.length > DIRECTOR_NOTE_MAX) throw new Error(`The director's note can be at most ${DIRECTOR_NOTE_MAX} characters.`)
    this.requireConversation(id)
    this.getDb().prepare(`UPDATE conversations SET director_note = ?, updated_at = ${NOW} WHERE id = ?`).run(clean, id)
    return this.getConversation(id)
  }

  /** How long the narrator's replies should be in this chat. */
  setReplyLength(id: string, length: ReplyLength): ConversationView {
    if (!REPLY_LENGTHS.includes(length)) throw new Error(`Unknown reply length "${length}".`)
    this.requireConversation(id)
    this.getDb().prepare('UPDATE conversations SET reply_length = ? WHERE id = ?').run(length, id)
    return this.getConversation(id)
  }

  /** The saved "Previously on…" recap of this chat, if any (see recap.ts). */
  getRecap(id: string): string {
    return this.requireConversation(id).recap ?? ''
  }

  /** Saves the newest recap (JSON from recap.ts). Never touches the story itself. */
  setRecap(id: string, recapJson: string): void {
    this.requireConversation(id)
    this.getDb().prepare('UPDATE conversations SET recap = ? WHERE id = ?').run(recapJson, id)
  }

  // --------------------------------------------------------------- messages

  /**
   * Saves a new message under `parentId` (null = first message) and makes it the
   * end of the branch on screen. Messages are only ever added, never changed.
   */
  addMessage(
    conversationId: string,
    parentId: string | null,
    role: MessageRole,
    content: string,
    generation: GenerationMeta | null,
    revisionOfId: string | null = null,
    /** Who wrote a message of yours. Default: the persona the chat uses now. */
    personaId: string | null | undefined = undefined
  ): string {
    const db = this.getDb()
    const conv = this.requireConversation(conversationId)
    if (parentId) this.requireMessage(conversationId, parentId)
    const id = randomUUID()
    const writer = role === 'user' ? (personaId === undefined ? conv.persona_character_id : personaId) : null
    transaction(db, () => {
      db.prepare(
        `INSERT INTO messages
           (id, conversation_id, parent_message_id, role, speaker_character_id, content, generation_meta, revision_of_id,
            persona_character_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        conversationId,
        parentId,
        role,
        role === 'assistant' ? conv.character_id : null,
        content,
        JSON.stringify(generation ?? {}),
        revisionOfId,
        writer
      )
      db.prepare(
        `UPDATE conversations SET active_leaf_id = ?, updated_at = ${NOW} WHERE id = ?`
      ).run(id, conversationId)
    })
    return id
  }

  /** An edit is saved as a new version next to the original; the original is kept. */
  editMessage(conversationId: string, messageId: string, content: string): string {
    if (!content.trim()) throw new Error('A message cannot be empty.')
    const original = this.requireMessage(conversationId, messageId)
    return this.addMessage(
      conversationId,
      original.parent_message_id,
      original.role,
      content,
      original.role === 'assistant' ? { ...parseMeta(original.generation_meta), edited: true } : null,
      messageId,
      // An edited copy of your message is still written by whoever wrote the original.
      original.persona_character_id
    )
  }

  /**
   * Shows a different branch. The chosen message is followed down to its newest
   * reply, so switching back to an older version brings back what came after it.
   */
  selectBranch(conversationId: string, messageId: string): void {
    this.requireMessage(conversationId, messageId)
    const leaf = this.newestLeafUnder(conversationId, messageId)
    this.getDb()
      .prepare('UPDATE conversations SET active_leaf_id = ? WHERE id = ?')
      .run(leaf, conversationId)
  }

  /**
   * Permanently deletes a message and every reply that came after it (they were
   * answers to it, so they would make no sense without it). Other versions of the
   * message (its siblings) are kept, and the chat switches to one of them if possible.
   * Returns how many messages were removed.
   */
  deleteMessage(conversationId: string, messageId: string): number {
    const db = this.getDb()
    const msg = this.requireMessage(conversationId, messageId)
    const doomed = this.descendantsOf(conversationId, messageId)
    this.refuseIfReferenced(doomed, null)
    withDeletesAllowed(db, () => {
      this.detachSuggestions(doomed, null)
      // Pick what to show afterwards: the newest other version, or else the parent.
      const sibling = this.siblingsOf(conversationId, msg.parent_message_id)
        .filter((id) => id !== messageId)
        .at(-1)
      const next = sibling ? this.newestLeafUnder(conversationId, sibling) : msg.parent_message_id
      db.prepare(`UPDATE conversations SET active_leaf_id = ?, updated_at = ${NOW} WHERE id = ?`).run(
        next,
        conversationId
      )
      const placeholders = doomed.map(() => '?').join(',')
      // Edited copies of a deleted message keep their text but lose the link back.
      db.prepare(
        `UPDATE messages SET revision_of_id = NULL WHERE revision_of_id IN (${placeholders}) AND id NOT IN (${placeholders})`
      ).run(...doomed, ...doomed)
      db.prepare(`DELETE FROM messages WHERE id IN (${placeholders})`).run(...doomed)
    })
    return doomed.length
  }

  /** The message a message answers (null for the first message). */
  parentOf(conversationId: string, messageId: string): string | null {
    return this.requireMessage(conversationId, messageId).parent_message_id
  }

  /** The visible branch with ids and roles, oldest first (used by the memory scanner). */
  visibleMessages(
    conversationId: string
  ): Array<{ id: string; role: MessageRole; content: string; speaker: string | null }> {
    return this.getConversation(conversationId).messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      speaker: m.speakerName
    }))
  }

  /**
   * The visible branch as plain role/content pairs, for building the AI prompt.
   * Your own messages also say who wrote them (`speaker`).
   */
  historyUpTo(
    conversationId: string,
    messageId: string | null
  ): Array<{ id: string; role: MessageRole; content: string; speaker?: string; interlude?: string }> {
    const conv = this.requireConversation(conversationId)
    const names = this.speakerNames(conv)
    const out: Array<{ id: string; role: MessageRole; content: string; speaker?: string; interlude?: string }> = []
    let current = messageId
    while (current) {
      const row = this.requireMessage(conversationId, current)
      const interlude = row.role === 'assistant' ? parseMeta(row.generation_meta).interlude : undefined
      out.push(
        row.role === 'user'
          ? { id: row.id, role: row.role, content: row.content, speaker: names(row) }
          : interlude
            ? { id: row.id, role: row.role, content: row.content, interlude: interlude.title ?? '' }
            : { id: row.id, role: row.role, content: row.content }
      )
      current = row.parent_message_id
    }
    return out.reverse()
  }

  /** Every name you have played under in this chat (for the memory scanner). */
  playerNames(conversationId: string): string[] {
    const conv = this.requireConversation(conversationId)
    const names = new Set<string>([this.playerOf(conv).name, conv.user_name])
    const rows = this.getDb()
      .prepare(
        `SELECT DISTINCT c.name FROM messages m JOIN characters c ON c.id = m.persona_character_id
          WHERE m.conversation_id = ?`
      )
      .all(conversationId) as Array<{ name: string }>
    for (const r of rows) names.add(r.name)
    return [...names]
  }

  /** Who you play in a chat now: its persona's copy, or the name typed just for it. */
  private playerOf(conv: ConversationRow): { name: string; description: string } {
    if (conv.persona_character_id) {
      const row = this.getDb().prepare('SELECT name, summary FROM characters WHERE id = ?').get(conv.persona_character_id) as
        | { name: string; summary: string }
        | undefined
      if (row) return { name: row.name, description: row.summary }
    }
    return { name: conv.user_name, description: conv.user_persona }
  }

  /**
   * Who wrote a message of yours: the persona it was written as, or else the
   * chat's own typed name (messages from before personas existed, or written
   * without a persona).
   */
  private speakerNames(conv: ConversationRow): (row: MessageRow) => string {
    const cache = new Map<string, string>()
    const stmt = this.getDb().prepare('SELECT name FROM characters WHERE id = ?')
    return (row) => {
      const pid = row.persona_character_id
      if (!pid) return conv.user_name
      if (!cache.has(pid)) cache.set(pid, ((stmt.get(pid) as { name: string } | undefined)?.name ?? conv.user_name))
      return cache.get(pid)!
    }
  }

  /**
   * Every version of a message (it and its siblings, oldest first), with their text,
   * for the versions picker. How many replies follow each one is included, so the
   * picker can say that switching keeps them.
   */
  listVersions(conversationId: string, messageId: string): VersionView[] {
    this.requireConversation(conversationId)
    const row = this.requireMessage(conversationId, messageId)
    const ids = this.siblingsOf(conversationId, row.parent_message_id)
    const get = this.getDb().prepare('SELECT * FROM messages WHERE id = ?')
    const count = this.getDb().prepare('SELECT COUNT(*) AS n FROM messages WHERE parent_message_id = ? AND archived_at IS NULL')
    return ids.map((id, i) => {
      const m = get.get(id) as unknown as MessageRow
      const meta = parseMeta(m.generation_meta)
      return {
        id,
        index: i + 1,
        content: m.content,
        createdAt: m.created_at,
        generation: Object.keys(meta).length ? meta : null,
        hasReplies: Number((count.get(id) as { n: number }).n) > 0
      }
    })
  }

  // ---------------------------------------------------------------- helpers

  private visiblePath(conv: ConversationRow): MessageView[] {
    const path: MessageRow[] = []
    let current = conv.active_leaf_id
    const seen = new Set<string>()
    while (current && !seen.has(current)) {
      seen.add(current)
      const row = this.getDb().prepare('SELECT * FROM messages WHERE id = ?').get(current) as
        | MessageRow
        | undefined
      if (!row) break
      path.push(row)
      current = row.parent_message_id
    }
    path.reverse()
    const names = this.speakerNames(conv)
    const portraits = new Map<string, string | null>()
    const portraitOf = (pid: string | null): string | null => {
      if (!pid) return null
      if (!portraits.has(pid)) portraits.set(pid, this.portraitFor(pid))
      return portraits.get(pid)!
    }
    return path.map((row) => {
      const siblingIds = this.siblingsOf(conv.id, row.parent_message_id)
      // A hidden message should never be on screen, but be safe if it is the leaf.
      const index = siblingIds.indexOf(row.id)
      const meta = parseMeta(row.generation_meta)
      return {
        id: row.id,
        parentId: row.parent_message_id,
        role: row.role,
        content: row.content,
        createdAt: row.created_at,
        revisionOfId: row.revision_of_id,
        siblingIds: index >= 0 ? siblingIds : [row.id],
        siblingIndex: index >= 0 ? index + 1 : 1,
        siblingCount: index >= 0 ? siblingIds.length : 1,
        generation: Object.keys(meta).length ? meta : null,
        speakerName: row.role === 'user' ? names(row) : null,
        speakerPortrait: row.role === 'user' ? portraitOf(row.persona_character_id) : null
      }
    })
  }

  private siblingsOf(conversationId: string, parentId: string | null): string[] {
    const rows = this.getDb()
      .prepare(
        `SELECT id FROM messages
          WHERE conversation_id = ? AND parent_message_id IS ? AND archived_at IS NULL
          ORDER BY created_at, rowid`
      )
      .all(conversationId, parentId) as Array<{ id: string }>
    return rows.map((r) => r.id)
  }

  /** The message itself plus every message below it in the tree, hidden ones included. */
  private descendantsOf(conversationId: string, messageId: string): string[] {
    const rows = this.getDb()
      .prepare(
        `WITH RECURSIVE tree(id) AS (
           SELECT ?
           UNION ALL
           SELECT m.id FROM messages m JOIN tree ON m.parent_message_id = tree.id
            WHERE m.conversation_id = ?
         )
         SELECT id FROM tree`
      )
      .all(messageId, conversationId) as Array<{ id: string }>
    return rows.map((r) => r.id)
  }

  /**
   * Suggestions that were never approved do not stop a delete. Before the messages
   * go, pending suggestions based on them are withdrawn (marked 'superseded' with a
   * note), and every unapproved suggestion lets go of its link to them. The
   * suggestion itself, with its quoted words, stays in the review history.
   */
  private detachSuggestions(messageIds: string[], conversationId: string | null): void {
    const db = this.getDb()
    this.detachDeletedMemories(messageIds, conversationId)
    for (const id of messageIds) {
      db.prepare(
        `UPDATE memory_proposals
            SET status = 'superseded', reviewed_at = ${NOW},
                review_note = 'Withdrawn: the message it came from was deleted.'
          WHERE status = 'pending'
            AND (source_message_id = ?1
                 OR EXISTS (SELECT 1 FROM json_each(memory_proposals.sources) j
                             WHERE json_extract(j.value, '$.messageId') = ?1))`
      ).run(id)
      db.prepare(
        "UPDATE memory_proposals SET source_message_id = NULL WHERE source_message_id = ? AND status <> 'approved'"
      ).run(id)
    }
    if (conversationId) {
      db.prepare(
        `UPDATE memory_proposals
            SET status = 'superseded', reviewed_at = ${NOW},
                review_note = 'Withdrawn: the chat it came from was deleted.'
          WHERE status = 'pending' AND source_conversation_id = ?`
      ).run(conversationId)
      db.prepare(
        "UPDATE memory_proposals SET source_conversation_id = NULL WHERE source_conversation_id = ? AND status <> 'approved'"
      ).run(conversationId)
    }
  }

  /**
   * Memories must keep their sources. If any approved memory points at these messages
   * (or this chat), deleting is refused rather than leaving a memory with no source.
   */
  private refuseIfReferenced(messageIds: string[], conversationId: string | null): void {
    const db = this.getDb()
    const count = (sql: string, ...params: string[]) =>
      Number((db.prepare(sql).get(...params) as { n: number }).n)
    // When a whole chat is deleted forever, its own bonds go with it (they belong to
    // that chat), so their links do not stop it. Any other memory still does.
    const own = conversationId ?? '' // '' matches no chat
    let refs = 0
    for (const id of messageIds) {
      refs +=
        count(
          `SELECT COUNT(*) AS n FROM source_refs WHERE source_type = 'message' AND source_id = ?1
              AND NOT (record_table = 'bonds' AND record_id IN (SELECT id FROM bonds WHERE conversation_id = ?2))
              AND NOT (record_table = 'chat_clock' AND record_id IN (SELECT id FROM chat_clock WHERE conversation_id = ?2))
              AND NOT (record_table = 'rumours' AND record_id IN (SELECT id FROM rumours WHERE conversation_id = ?2))`,
          id,
          own
        ) +
        this.approvedStillSaved(
          `source_message_id = ?1 AND status = 'approved' AND NOT (kind IN ('bond', 'time', 'rumour') AND source_conversation_id IS ?2)`,
          id,
          own
        ) +
        count('SELECT COUNT(*) AS n FROM character_knowledge WHERE learned_in_message_id = ?', id)
    }
    if (conversationId) {
      refs +=
        count("SELECT COUNT(*) AS n FROM source_refs WHERE source_type = 'conversation' AND source_id = ?", conversationId) +
        this.approvedStillSaved("source_conversation_id = ?1 AND status = 'approved' AND COALESCE(kind, '') NOT IN ('bond', 'time', 'rumour')", conversationId) +
        count('SELECT COUNT(*) AS n FROM events WHERE conversation_id = ?', conversationId)
    }
    if (refs > 0)
      throw new Error(
        `Saved world memories use this as their source (${refs} link${refs === 1 ? '' : 's'}), so it cannot be deleted.`
      )
  }

  /**
   * Approved suggestions matching `where` whose memory is still saved. One whose memory
   * was deleted forever (World memory, Removed tab) no longer holds the chat back.
   */
  private approvedStillSaved(where: string, ...params: string[]): number {
    const db = this.getDb()
    const tables = new Set(Object.values(MEMORY_TABLES))
    const rows = db
      .prepare(`SELECT target_table, target_id FROM memory_proposals WHERE ${where}`)
      .all(...params) as Array<{ target_table: string; target_id: string | null }>
    return rows.filter(
      (r) =>
        // Anything unexpected counts as still saved: refusing is the safe side.
        !r.target_id || !tables.has(r.target_table) || db.prepare(`SELECT 1 FROM ${r.target_table} WHERE id = ?`).get(r.target_id) !== undefined
    ).length
  }

  /** Approved suggestions whose memory was deleted forever stop pointing at messages that are being deleted. */
  private detachDeletedMemories(messageIds: string[], conversationId: string | null): void {
    const db = this.getDb()
    const tables = new Set(Object.values(MEMORY_TABLES))
    const gone = (r: { target_table: string; target_id: string | null }) =>
      !!r.target_id && tables.has(r.target_table) && db.prepare(`SELECT 1 FROM ${r.target_table} WHERE id = ?`).get(r.target_id) === undefined
    const pick = (sql: string, param: string) =>
      (db.prepare(`SELECT id, target_table, target_id FROM memory_proposals WHERE status = 'approved' AND ${sql}`).all(param) as Array<{
        id: string
        target_table: string
        target_id: string | null
      }>).filter(gone)
    for (const id of messageIds)
      for (const r of pick('source_message_id = ?', id))
        db.prepare('UPDATE memory_proposals SET source_message_id = NULL WHERE id = ?').run(r.id)
    if (conversationId)
      for (const r of pick("source_conversation_id = ? AND COALESCE(kind, '') NOT IN ('bond', 'time', 'rumour')", conversationId))
        db.prepare('UPDATE memory_proposals SET source_conversation_id = NULL, source_message_id = NULL WHERE id = ?').run(r.id)
  }

  private newestLeafUnder(conversationId: string, messageId: string): string {
    let current = messageId
    for (;;) {
      const next = this.siblingsOf(conversationId, current).at(-1)
      if (!next) return current
      current = next
    }
  }

  private requireConversation(id: string): ConversationRow {
    const row = this.getDb()
      .prepare('SELECT * FROM conversations WHERE id = ? AND archived_at IS NULL')
      .get(id) as ConversationRow | undefined
    if (!row) throw new Error('That chat no longer exists.')
    return row
  }

  private requireMessage(conversationId: string, id: string): MessageRow {
    const row = this.getDb()
      .prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ?')
      .get(id, conversationId) as MessageRow | undefined
    if (!row) throw new Error('That message no longer exists.')
    return row
  }
}

// ------------------------------------------------------------------ internals

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

interface CharacterRow {
  id: string
  name: string
  summary: string
  details: string
}

interface ConversationRow {
  id: string
  title: string
  mode: ChatMode
  character_id: string | null
  user_name: string
  user_persona: string
  persona_character_id: string | null
  active_leaf_id: string | null
  director_note: string
  recap: string
  reply_length: ReplyLength
}

interface MessageRow {
  id: string
  conversation_id: string
  parent_message_id: string | null
  role: MessageRole
  content: string
  generation_meta: string
  created_at: string
  revision_of_id: string | null
  persona_character_id: string | null
}

function cleanUserName(name: string): string {
  const clean = name.trim() || 'You'
  if (clean.length > USER_NAME_MAX) throw new Error(`Your name can be at most ${USER_NAME_MAX} characters.`)
  return clean
}

function cleanPersona(text: string): string {
  const clean = text.trim()
  if (clean.length > PERSONA_MAX)
    throw new Error(`Your character description can be at most ${PERSONA_MAX.toLocaleString('en')} characters.`)
  return clean
}

function toCard(row: CharacterRow): CharacterCard {
  let details: Record<string, unknown> = {}
  try {
    details = JSON.parse(row.details) as Record<string, unknown>
  } catch {
    // A damaged details field should not hide the character.
  }
  const text = (key: string) => (typeof details[key] === 'string' ? (details[key] as string) : '')
  return {
    id: row.id,
    name: row.name,
    description: row.summary,
    personality: text('personality'),
    scenario: text('scenario'),
    greeting: text('greeting'),
    exampleDialogue: text('exampleDialogue')
  }
}

function parseMeta(json: string): GenerationMeta {
  try {
    return JSON.parse(json) as GenerationMeta
  } catch {
    return {}
  }
}

/**
 * Runs `fn` with deleting switched on (see migration 3). The flag lives only inside
 * this transaction: it is switched off again before committing, and a failure rolls
 * everything back, flag included.
 */
export function withDeletesAllowed(db: DatabaseSync, fn: () => void): void {
  transaction(db, () => {
    db.prepare("INSERT INTO meta (key, value) VALUES ('allow_delete', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run()
    fn()
    db.prepare("DELETE FROM meta WHERE key = 'allow_delete'").run()
  })
}

/**
 * Runs `fn` inside a transaction (all or nothing). If a transaction is already
 * running, `fn` simply joins it, so these helpers can call each other.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE;')
  try {
    const result = fn()
    db.exec('COMMIT;')
    return result
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}
