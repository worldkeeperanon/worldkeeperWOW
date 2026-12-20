// Character spotlight: nobody gets forgotten in a long story.
//
// In a story that runs for weeks, the narrator tends to keep using the same few
// characters (often the famous canon ones) and quietly drops the rest. The
// spotlight counts how many messages ago each character was last in the story,
// and when someone has been away too long it adds ONE short note to the prompt:
//
//   Spotlight: these characters haven't appeared in a while: Mira Vale (OC, last
//   seen 41 messages ago), Teodor Ash (OC, never yet). If it fits the scene, bring
//   one of them in soon (arriving, a message, or someone mentioning them). Don't force it.
//
// Who is watched:
//   - original characters (the OC tag), always;
//   - characters who have already been part of THIS story (they spoke, or were named
//     in at least two messages), so someone who drifts away comes back;
//   - anyone you pinned with "Keep in the story".
// Characters you mark "Leave out" are never suggested. "Bring back next reply" puts
// someone at the front until they appear.
//
// At most two names go in the note, so it costs a few dozen tokens and never
// crowds out the saved memories.

import { normalizeName } from './characterMatch'

/** This chat's spotlight choices (saved as JSON on the chat). */
export interface SpotlightChoices {
  /** Spotlight turned off for this chat. */
  off?: boolean
  /** Messages away before someone is suggested. Missing = DEFAULT_AFTER. */
  after?: number
  /** Character ids always watched. */
  keep?: string[]
  /** Character ids never suggested. */
  skip?: string[]
  /** Character ids to bring in as soon as possible (until they appear). */
  soon?: string[]
}

export const DEFAULT_AFTER = 25
export const MIN_AFTER = 5
export const MAX_AFTER = 200
/** Names in one note. */
export const MAX_PICKS = 2

export interface SpotlightCandidate {
  id: string
  name: string
  aliases: string[]
  isOriginal: boolean
}

export interface SpotlightEntry {
  id: string
  name: string
  isOriginal: boolean
  /** Messages since they were last in the story (0 = the newest message), or null if never. */
  lastSeen: number | null
  /** How many messages of this story they appear in. */
  appearances: number
  kept: boolean
  skipped: boolean
  soon: boolean
  /** Watched: OC, kept, or already part of this story. */
  watched: boolean
  /** Away long enough to be suggested now. */
  due: boolean
}

export interface SpotlightView {
  choices: SpotlightChoices
  after: number
  /** The chat's length in messages. */
  messages: number
  entries: SpotlightEntry[]
  /** Who the next reply's note will name. */
  picks: string[]
  /** The note as the narrator will get it, or null for none. */
  note: string | null
  /** Characters not watched yet, for "Keep in the story…". */
  others: Array<{ id: string; name: string }>
}

function ids(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length < 100))].slice(0, 500) : []
}

/** Reads the saved JSON; anything odd becomes "no choices". */
export function parseSpotlight(json: string | null | undefined): SpotlightChoices {
  try {
    const raw = JSON.parse(json || '{}') as Record<string, unknown>
    if (!raw || typeof raw !== 'object') return {}
    return cleanSpotlight(raw as SpotlightChoices)
  } catch {
    return {}
  }
}

/** Keeps only valid values. */
export function cleanSpotlight(raw: SpotlightChoices): SpotlightChoices {
  const out: SpotlightChoices = {}
  if (raw.off === true) out.off = true
  if (typeof raw.after === 'number' && Number.isFinite(raw.after)) out.after = Math.round(Math.min(MAX_AFTER, Math.max(MIN_AFTER, raw.after)))
  for (const k of ['keep', 'skip', 'soon'] as const) {
    const list = ids(raw[k])
    if (list.length) out[k] = list
  }
  return out
}

function haystack(text: string): string {
  return ` ${normalizeName(text).replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ')} `
}

/** The words that mean this character in a message: full name, capitalised aliases, a first name only they have. */
function namesOf(c: SpotlightCandidate, firstCount: Map<string, number>): string[] {
  const out = [c.name, ...c.aliases.filter((a) => /\p{Lu}/u.test(a))].map((n) => normalizeName(n)).filter((n) => n.length > 1)
  const n = normalizeName(c.name)
  const first = n.includes(' ') ? n.split(' ')[0] : null
  if (first && first.length > 2 && firstCount.get(first) === 1) out.push(first)
  return [...new Set(out)]
}

/**
 * How long each character has been away. `messages` is the story, oldest first.
 * Only characters who are watched or whom you made a choice about are returned.
 */
export function spotlightStatus(messages: string[], candidates: SpotlightCandidate[], choices: SpotlightChoices): SpotlightEntry[] {
  const after = choices.after ?? DEFAULT_AFTER
  const keep = new Set(choices.keep ?? [])
  const skip = new Set(choices.skip ?? [])
  const soon = new Set(choices.soon ?? [])
  const firstCount = new Map<string, number>()
  for (const c of candidates) {
    const n = normalizeName(c.name)
    if (n.includes(' ')) firstCount.set(n.split(' ')[0], (firstCount.get(n.split(' ')[0]) ?? 0) + 1)
  }
  const names = candidates.map((c) => namesOf(c, firstCount))
  const last = new Array<number>(candidates.length).fill(-1)
  const count = new Array<number>(candidates.length).fill(0)
  messages.forEach((m, i) => {
    const hay = haystack(m)
    candidates.forEach((_, k) => {
      if (names[k].some((n) => hay.includes(` ${n} `))) {
        last[k] = i
        count[k]++
      }
    })
  })
  const total = messages.length
  const out: SpotlightEntry[] = []
  candidates.forEach((c, k) => {
    const lastSeen = last[k] >= 0 ? total - 1 - last[k] : null
    const watched = c.isOriginal || keep.has(c.id) || count[k] >= 2
    const chose = keep.has(c.id) || skip.has(c.id) || soon.has(c.id)
    if (!watched && !chose) return
    const away = lastSeen ?? total
    // Someone never in the story is only brought in when you ask ("Bring in soon"): on
    // their own, the never-seen OCs were introduced one after another, two per reply,
    // and new people kept walking in. The spotlight brings people back.
    const due =
      !skip.has(c.id) && (soon.has(c.id) || (watched && lastSeen !== null && away >= after && total >= Math.min(after, 10)))
    out.push({
      id: c.id,
      name: c.name,
      isOriginal: c.isOriginal,
      lastSeen,
      appearances: count[k],
      kept: keep.has(c.id),
      skipped: skip.has(c.id),
      soon: soon.has(c.id),
      watched,
      due
    })
  })
  // Longest away first (never seen = away the whole story), the same order the note uses.
  return out.sort((a, b) => (b.lastSeen ?? total) - (a.lastSeen ?? total) || a.name.localeCompare(b.name))
}

/**
 * Who the next note names: "bring back" requests first, then whoever has been away
 * the longest (never seen counts as away the whole story). OCs and canon characters
 * are treated the same, so everyone takes turns.
 */
export function spotlightPicks(entries: SpotlightEntry[], messages: number, max = MAX_PICKS): SpotlightEntry[] {
  const away = (e: SpotlightEntry) => e.lastSeen ?? messages
  return entries
    .filter((e) => e.due)
    .sort((a, b) => Number(b.soon) - Number(a.soon) || away(b) - away(a) || a.name.localeCompare(b.name))
    .slice(0, max)
}

/** The short note for the narrator, or null when nobody is due. */
export function spotlightNote(picks: SpotlightEntry[]): string | null {
  if (!picks.length) return null
  const who = picks
    .map((p) => {
      const tags = [p.isOriginal ? 'OC' : '', p.lastSeen === null ? 'not in the story yet' : `last seen ${p.lastSeen} messages ago`].filter(Boolean)
      return `${p.name} (${tags.join(', ')})`
    })
    .join('; ')
  const asked = picks.some((p) => p.soon)
  const one = picks.length === 1
  // Someone who was never in the story isn't "away" and can't come "back".
  const allNew = picks.every((p) => p.lastSeen === null)
  const lead = allNew
    ? one
      ? 'this character is not in the story yet'
      : 'these characters are not in the story yet'
    : one
      ? 'this character has been away from the story'
      : 'these characters have been away from the story'
  return (
    `Spotlight: ${lead}: ${who}. ` +
    (asked
      ? 'The user asked for them: bring them into the scene in this reply in a way that makes sense (arriving, a message, or someone running into them).'
      : `When it fits the scene, bring ${one ? 'them' : 'one of them'} in soon in a natural way (arriving, a message, or someone mentioning them). Do not force it into a scene where it makes no sense.`)
  )
}

/** Everything the Spotlight window shows, and the note for the next reply. */
export function spotlightView(messages: string[], candidates: SpotlightCandidate[], choices: SpotlightChoices): SpotlightView {
  const entries = choices.off ? [] : spotlightStatus(messages, candidates, choices)
  const picks = spotlightPicks(entries, messages.length)
  return {
    choices,
    after: choices.after ?? DEFAULT_AFTER,
    messages: messages.length,
    entries,
    picks: picks.map((p) => p.id),
    note: spotlightNote(picks),
    others: candidates
      .filter((c) => !entries.some((e) => e.id === c.id))
      .map((c) => ({ id: c.id, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
}

/** "Bring back" requests that the new reply answered (they appear in it) are done. */
export function answeredSoon(choices: SpotlightChoices, reply: string, candidates: SpotlightCandidate[]): string[] {
  const soon = choices.soon ?? []
  if (!soon.length) return []
  const firstCount = new Map<string, number>()
  for (const c of candidates) {
    const n = normalizeName(c.name)
    if (n.includes(' ')) firstCount.set(n.split(' ')[0], (firstCount.get(n.split(' ')[0]) ?? 0) + 1)
  }
  const hay = haystack(reply)
  return soon.filter((id) => {
    const c = candidates.find((x) => x.id === id)
    return c ? namesOf(c, firstCount).some((n) => hay.includes(` ${n} `)) : true
  })
}
