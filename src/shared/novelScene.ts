// Turns a chat into the "pages" and "cast" of visual novel mode.
//
// Visual novel mode shows the same messages as the normal chat, just differently:
//   - PAGES: the text box shows one piece at a time. A narrator reply is cut at its
//     speaker labels ((Narrator), (Mira), ...) and again at blank lines, so each page
//     is one speaker's paragraph. Your own message is one page.
//   - CAST: the characters standing on the stage for a page: everyone in the SCENE.
//     A character is in the scene if they spoke, or the narrator named them, in the
//     last few messages (SCENE_MESSAGES). So in a group scene everyone stays on stage
//     together instead of popping in and out, and someone who has been quiet for a
//     few exchanges steps off. At most four (the most recent), and the speaker is
//     always among them. While the narrator talks, nobody is shown.
//   - EXPRESSION: each character on stage shows the picture for their current
//     expression (see expressions.ts): the narrator's tag, or a guess from their
//     action. A character keeps it while they are quiet, and goes back to their
//     portrait when they speak again in a new message without one.
//
// Nothing here changes the chat: it only decides how to show it.

import { hasLabels, isNarratorLabel, parseNarration, type NarrationLine } from './narration'
import { matchCharacter, normalizeName, type NamedCharacter } from './characterMatch'
import { pickExpression, withoutSpeech, type ExpressionPicture } from './expressions'
import { outfitFromLines, outfitFromNarration, outfitSet, outfitsOf, type OutfitCharacter } from './outfits'

export interface NovelMessage {
  id: string
  /** 'narrator' is treated like an AI reply. */
  role: 'user' | 'assistant' | 'system' | 'narrator'
  content: string
  /** For your own messages: who wrote it (your name or persona at the time). */
  speakerName: string | null
  speakerPortrait: string | null
}

export interface NovelPage {
  /** Unique within the chat: message id + page number. */
  key: string
  messageId: string
  role: 'user' | 'assistant'
  /** The name shown on the name plate; null for the narrator. */
  speaker: string | null
  /** The narrator's expression tag on this speaker's label ("angry"), if any. */
  expression: string | null
  /** The narrator's outfit tag on this speaker's label ("pajamas"), if any. */
  outfit?: string | null
  lines: NarrationLine[]
  /** True for the first page of its message (where a reply "starts"). */
  first: boolean
  /** For your own pages: your portrait at the time. */
  portraitUrl: string | null
}

export interface NovelCharacter extends NamedCharacter, OutfitCharacter {
  characterId: string
  portraitUrl: string
  isPersona: boolean
  /** Pictures tagged with an expression. Missing = none. */
  expressions?: ExpressionPicture[]
}

export interface CastMember {
  /** Stable id, so a character keeps their spot between pages. */
  key: string
  name: string
  portraitUrl: string | null
  /** The expression shown ("angry"), or null when it is the portrait. */
  expression: string | null
  /** The outfit they are wearing, when they have more than one ('usual' = their normal look). */
  outfit?: string | null
  speaking: boolean
  isPlayer: boolean
}

export const MAX_CAST = 4

/**
 * Your own changes to who is on stage in one chat (the "Who's here" button).
 *   - pinned: character ids that stay on stage even when nobody mentions them.
 *   - hidden: character id -> the message that was showing when you took them off.
 *     They stay off until a later message names them or they speak again.
 */
export interface StageChoices {
  pinned: string[]
  hidden: Record<string, string>
  /** character id -> outfit you chose by hand. Missing = Auto (the story decides). */
  outfits?: Record<string, string>
}
/** A character who has not spoken or been named in this many messages leaves the stage. */
export const SCENE_MESSAGES = 6

/** Words the narrator uses for someone it hasn't named yet: "Stranger", "The hooded woman", "???". */
const PLACEHOLDER_WORDS = new Set(
  ('stranger unknown someone somebody figure voice person woman man girl boy lady gentleman kid child ' +
    'mysterious hooded cloaked masked tall old young the a an white haired silver dark')
    .split(' ')
)

/** True for a label like (Stranger) or (Mysterious Woman): a stand-in until we learn who it is. */
export function isPlaceholderName(label: string): boolean {
  const words = normalizeName(label).replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  return words.every((w) => PLACEHOLDER_WORDS.has(w)) && words.some((w) => !['the', 'a', 'an'].includes(w))
}

const isNarrator = isNarratorLabel

/** Cuts a list of lines into paragraphs at blank lines. */
function paragraphs(lines: NarrationLine[]): NarrationLine[][] {
  const out: NarrationLine[][] = []
  let current: NarrationLine[] = []
  for (const line of lines) {
    if (line.kind === 'text' && line.text.trim() === '') {
      if (current.length) out.push(current)
      current = []
    } else current.push(line)
  }
  if (current.length) out.push(current)
  return out
}

function textLines(text: string): NarrationLine[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((t) => ({ kind: 'text' as const, text: t.trimEnd() }))
}

/** One message's pages. `userName` is used for your messages that have no saved speaker. */
export function messagePages(message: NovelMessage, userName: string): NovelPage[] {
  if (message.role === 'system') return []
  const pages: Omit<NovelPage, 'key' | 'first'>[] = []
  if (message.role === 'user') {
    for (const para of paragraphs(textLines(message.content))) {
      pages.push({
        messageId: message.id,
        role: 'user',
        speaker: message.speakerName ?? userName,
        expression: null,
        lines: para,
        portraitUrl: message.speakerPortrait
      })
    }
  } else {
    const blocks = parseNarration(message.content)
    const labelled = hasLabels(blocks)
    for (const block of labelled ? blocks : [{ speaker: null, expression: null, lines: textLines(message.content) }]) {
      const speaker = isNarrator(block.speaker) ? null : block.speaker
      const expression = speaker ? block.expression : null
      const outfit = speaker ? (block.outfit ?? null) : null
      for (const para of paragraphs(block.lines)) {
        pages.push({ messageId: message.id, role: 'assistant', speaker, expression, outfit, lines: para, portraitUrl: null })
      }
    }
  }
  // An empty message (for example a reply that has not started yet) still gets a page.
  if (pages.length === 0) {
    pages.push({
      messageId: message.id,
      role: message.role === 'user' ? 'user' : 'assistant',
      speaker: message.role === 'user' ? (message.speakerName ?? userName) : null,
      expression: null,
      lines: [],
      portraitUrl: message.speakerPortrait
    })
  }
  return pages.map((p, i) => ({ ...p, key: `${message.id}:${i}`, first: i === 0 }))
}

export function buildPages(messages: NovelMessage[], userName: string): NovelPage[] {
  return messages.flatMap((m) => messagePages(m, userName))
}

/** Index of the first page of the newest reply, or the last page when the chat ends with your message. */
export function startOfLatestReply(pages: NovelPage[]): number {
  if (pages.length === 0) return 0
  const lastPage = pages[pages.length - 1]
  if (lastPage.role === 'user') return pages.length - 1
  let i = pages.length - 1
  while (i > 0 && !pages[i].first) i--
  return i
}

/**
 * True if `text` contains `name` as whole words, keeping its capital letters: "Resonance"
 * matches "Resonance!" but not "a humming resonance". Small letters may be either case,
 * so "the Lantern Witch" still matches "The Lantern Witch".
 */
function writtenAsName(text: string, name: string): boolean {
  const pattern = [...name.trim()]
    .map((ch) => {
      if (/\s/u.test(ch)) return '\\s+'
      if (/\p{Ll}/u.test(ch) && ch.toUpperCase() !== ch) return `[${ch}${ch.toUpperCase()}]`
      return ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
    })
    .join('')
    .replace(/(\\s\+)+/g, '\\s+')
  return new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'u').test(text)
}

/** Characters with a portrait whom this text names (full name, alias, or a first name only they have). */
export function mentionedIn<T extends NovelCharacter>(text: string, characters: T[]): T[] {
  // Names and text are compared as plain words, so "Ten-Shadows" matches "Ten-Shadows".
  const asWords = (t: string) => normalizeName(t).replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  const haystack = ` ${asWords(text)} `
  // First names come from the main name only: "Lantern" in the alias "the Lantern Witch" is not a first name.
  const firstOf = (c: T) => {
    const n = normalizeName(c.name)
    return n.includes(' ') ? n.split(' ')[0] : null
  }
  const firstNames = new Map<string, number>()
  for (const c of characters) {
    const first = firstOf(c)
    if (first) firstNames.set(first, (firstNames.get(first) ?? 0) + 1)
  }
  const found: { c: T; at: number }[] = []
  for (const c of characters) {
    let at = -1
    // Other names count only when they look like a name (have a capital letter) AND the
    // text writes them with that capital: a plain word such as "crows" is too common to
    // mean one person, and "a humming resonance" is not a character's technique called "Resonance".
    const names = [c.name, ...c.aliases.filter((a) => /\p{Lu}/u.test(a) && writtenAsName(text, a))]
    for (const n of names.map(asWords).filter(Boolean)) {
      const i = haystack.indexOf(` ${n} `)
      if (i >= 0 && (at < 0 || i < at)) at = i
    }
    const first = firstOf(c)
    if (first && first.length > 2 && firstNames.get(first) === 1) {
      const i = haystack.indexOf(` ${first} `)
      if (i >= 0 && (at < 0 || i < at)) at = i
    }
    if (at >= 0) found.push({ c, at })
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.c)
}

/** What a page shows someone doing: action lines, plus the text outside quoted speech. */
function actionText(page: NovelPage): string {
  return page.lines.map((l) => (l.kind === 'action' ? l.text : withoutSpeech(l.text))).join(' ')
}

/** Sentences of a narrator paragraph, so "Mira scowls." is read for Mira only. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?…])\s+|\n+/).filter((t) => t.trim())
}

/** Changes of clothes found in a chat, worked out once per list of pages. */
const outfitCache = new WeakMap<NovelPage[], { characters: unknown; changes: Array<{ at: number; id: string; outfit: string }> }>()

function outfitChanges<T extends NovelCharacter>(pages: NovelPage[], characters: T[]): Array<{ at: number; id: string; outfit: string }> {
  const cached = outfitCache.get(pages)
  if (cached && cached.characters === characters) return cached.changes
  const dressed = characters.filter((c) => outfitsOf(c).length >= 2)
  const changes: Array<{ at: number; id: string; outfit: string }> = []
  if (dressed.length)
    pages.forEach((p, at) => {
      if (p.speaker && (p.role === 'assistant' || p.role === 'user')) {
        // Someone's own lines: the narrator's tag, or what their action says they wear.
        const who = matchCharacter(p.speaker, dressed)
        const outfit = who ? outfitFromLines(who, p.outfit, actionText(p)) : null
        if (who && outfit) changes.push({ at, id: who.characterId, outfit })
      }
      if (p.role === 'user' || !p.speaker) {
        // Narration (or your own message): "Mira changes into her pajamas."
        const text = p.lines.map((l) => l.text).join('\n')
        for (const sentence of sentences(text)) {
          for (const c of mentionedIn(sentence, dressed)) {
            const outfit = outfitFromNarration(c, sentence)
            if (outfit) changes.push({ at, id: c.characterId, outfit })
          }
        }
      }
    })
  outfitCache.set(pages, { characters, changes })
  return changes
}

/**
 * What each character with more than one outfit is wearing at page `index`: your
 * choice in "Who's here", else the last change the story made, else nothing (the usual look).
 */
export function outfitsAt<T extends NovelCharacter>(pages: NovelPage[], index: number, characters: T[], choices?: StageChoices): Map<string, string> {
  const worn = new Map<string, string>()
  for (const c of outfitChanges(pages, characters)) if (c.at <= index) worn.set(c.id, c.outfit)
  for (const [id, outfit] of Object.entries(choices?.outfits ?? {})) if (outfit) worn.set(id, outfit)
  return worn
}

/** What everyone is wearing at the end of each message (for the classic chat view). */
export function outfitsByMessage<T extends NovelCharacter>(pages: NovelPage[], characters: T[], choices?: StageChoices): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>()
  const changes = outfitChanges(pages, characters)
  const worn = new Map<string, string>()
  let next = 0
  pages.forEach((p, at) => {
    while (next < changes.length && changes[next].at <= at) {
      worn.set(changes[next].id, changes[next].outfit)
      next++
    }
    const now = new Map(worn)
    for (const [id, outfit] of Object.entries(choices?.outfits ?? {})) if (outfit) now.set(id, outfit)
    out.set(p.messageId, now)
  })
  return out
}

/**
 * Who stands on the stage while page `index` is shown, and with which face.
 * Your own character keeps one spot even when you are matched as a world character too.
 */
export function castFor<T extends NovelCharacter>(
  pages: NovelPage[],
  index: number,
  characters: T[],
  choices?: StageChoices
): CastMember[] {
  const page = pages[index]
  if (!page) return []
  // The narrator has no face: while the narrator talks, the stage is empty. Characters
  // the narrator names still step in on the next character's line.
  if (page.role === 'assistant' && !page.speaker) return []

  // The scene: the pages of this message and of the few messages before it.
  const messageIds: string[] = []
  for (let i = index; i >= 0; i--) {
    if (!messageIds.includes(pages[i].messageId)) {
      if (messageIds.length === SCENE_MESSAGES) break
      messageIds.push(pages[i].messageId)
    }
  }
  // Only pages up to the one on screen count, so characters arrive as the story reaches them.
  const shown = pages.slice(0, index + 1).filter((p) => messageIds.includes(p.messageId))

  // Characters you took off stay off up to the last page of the message you did it on.
  const hiddenUntil = new Map<string, number>()
  for (const [id, messageId] of Object.entries(choices?.hidden ?? {})) {
    let last = -1
    for (let i = 0; i < pages.length; i++) if (pages[i].messageId === messageId) last = i
    if (last >= 0) hiddenUntil.set(`c:${id}`, last)
  }
  let pageAt = 0
  const worn = outfitsAt(pages, index, characters, choices)
  /** A character's pictures in the outfit they wear now. */
  const looks = (c: T) => {
    const set = outfitSet(c, worn.get(c.characterId))
    return { portraitUrl: set.base, pictures: set.expressions, outfit: outfitsOf(c).length >= 2 ? (worn.get(c.characterId) ?? outfitsOf(c)[0]) : null }
  }

  type Member = CastMember & { order: number; base: string | null; pictures: ExpressionPicture[]; faceFrom: string | null; pinned: boolean; arrived: number }
  const members = new Map<string, Member>()
  let order = 0
  const add = (key: string, member: { name: string; portraitUrl: string | null; isPlayer: boolean; pictures?: ExpressionPicture[]; outfit?: string | null }): Member | null => {
    if (pageAt <= (hiddenUntil.get(key) ?? -1)) return null
    const existing = members.get(key)
    if (existing) {
      existing.order = order++
      if (!existing.base && member.portraitUrl) existing.base = existing.portraitUrl = member.portraitUrl
      return existing
    }
    const created: Member = {
      key,
      name: member.name,
      portraitUrl: member.portraitUrl,
      expression: null,
      outfit: member.outfit ?? null,
      speaking: false,
      isPlayer: member.isPlayer,
      order: order++,
      base: member.portraitUrl,
      pictures: member.pictures ?? [],
      faceFrom: null,
      pinned: false,
      arrived: order - 1
    }
    members.set(key, created)
    return created
  }
  /** Sets the face for this moment. A new message without a fitting expression goes back to the portrait. */
  const setFace = (m: Member, messageId: string, tag: string | null, text: string, speaking: boolean) => {
    const picked = pickExpression(m.pictures, tag, text)
    if (picked) {
      m.expression = picked.label
      m.portraitUrl = picked.url
      m.faceFrom = messageId
    } else if (speaking && m.faceFrom !== messageId) {
      m.expression = null
      m.portraitUrl = m.base
      m.faceFrom = messageId
    }
  }
  const keyOf = (p: NovelPage): string | null => {
    if (p.role === 'user') {
      const who = matchCharacter(p.speaker, characters)
      return who ? `c:${who.characterId}` : `you:${normalizeName(p.speaker ?? 'you')}`
    }
    if (!p.speaker) return null
    const who = matchCharacter(p.speaker, characters)
    return who ? `c:${who.characterId}` : `n:${normalizeName(p.speaker)}`
  }

  for (const p of shown) {
    pageAt = pages.indexOf(p)
    if (p.role === 'user') {
      const who = matchCharacter(p.speaker, characters)
      const look = who ? looks(who) : null
      const m = add(keyOf(p)!, {
        name: p.speaker ?? 'You',
        // Your saved portrait at the time, unless the story put you in another outfit.
        portraitUrl: (who && worn.has(who.characterId) ? look!.portraitUrl : null) ?? p.portraitUrl ?? look?.portraitUrl ?? null,
        isPlayer: true,
        pictures: look?.pictures,
        outfit: look?.outfit
      })
      if (m) setFace(m, p.messageId, null, actionText(p), true)
    } else if (!p.speaker) {
      // Characters the narrator names in this paragraph step in (if they have a portrait),
      // and a sentence about them can change their face ("Mira scowls.").
      const text = p.lines.map((l) => l.text).join('\n')
      const named = mentionedIn(text, characters)
      for (const c of named) add(`c:${c.characterId}`, { name: c.name, isPlayer: c.isPersona, ...looks(c) })
      if (named.length)
        for (const sentence of sentences(text)) {
          const about = mentionedIn(sentence, named)
          const m = about.length === 1 ? members.get(`c:${about[0].characterId}`) : undefined
          if (m) setFace(m, p.messageId, null, withoutSpeech(sentence), false)
        }
    } else {
      const who = matchCharacter(p.speaker, characters)
      const m = add(keyOf(p)!, { name: who?.name ?? p.speaker, isPlayer: !!who?.isPersona, ...(who ? looks(who) : { portraitUrl: null }) })
      if (m) setFace(m, p.messageId, p.expression, actionText(p), true)
    }
  }

  // Characters you keep on stage by hand join everyone else (behind the ones the story just named).
  pageAt = index
  for (const id of choices?.pinned ?? []) {
    const c = characters.find((x) => x.characterId === id)
    if (!c) continue
    const key = `c:${id}`
    const fresh = !members.has(key)
    const m = add(key, { name: c.name, isPlayer: c.isPersona, ...looks(c) })
    if (!m) continue
    m.pinned = true
    if (fresh) m.order = -1
  }

  // A stand-in such as (Stranger) leaves once a named character arrives after its last
  // line: the narrator has told us who it was (the white-haired woman was Mei Mei).
  for (const m of [...members.values()]) {
    if (!m.key.startsWith('n:') || !isPlaceholderName(m.name)) continue
    if ([...members.values()].some((o) => o.key.startsWith('c:') && !o.isPlayer && o.arrived > m.order)) members.delete(m.key)
  }

  const speakerKey = keyOf(page)
  if (speakerKey && members.has(speakerKey)) members.get(speakerKey)!.speaking = true

  // Keep the most recent four, always including whoever speaks now.
  let list = [...members.values()]
  if (list.length > MAX_CAST) {
    const keep = new Set(
      [...list]
        .sort((a, b) => Number(b.speaking) - Number(a.speaking) || Number(b.pinned) - Number(a.pinned) || b.order - a.order)
        .slice(0, MAX_CAST)
        .map((m) => m.key)
    )
    list = list.filter((m) => keep.has(m.key))
  }
  // Your character stands on the left, the others in the order they arrived.
  const firstSeen = new Map([...members.keys()].map((k, i) => [k, i]))
  list.sort((a, b) => Number(b.isPlayer) - Number(a.isPlayer) || firstSeen.get(a.key)! - firstSeen.get(b.key)!)
  return list.map(({ order: _o, base: _b, pictures: _p, faceFrom: _f, pinned: _pin, arrived: _a, outfit, ...m }) => (outfit ? { ...m, outfit } : m))
}
