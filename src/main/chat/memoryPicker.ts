import type { MemoryRecordView, PickedMemoryInfo, WorldMemoryView } from '@shared/types'
import { keywordScores } from '../search/keywordSearch'

// Chooses which saved memories the narrator reads on this turn.
//
// A world can hold far more memories than fit in the model's context, so instead
// of sending everything in a fixed order, memories are ranked by the scene: who
// and what the recent messages mention.
//
//   1. Always: facts about the world as a whole (world state with no subject).
//   2. Mentioned: characters, places, groups and lore named in the scene, by their
//      name, other names or keywords.
//   3. Connected: beliefs, current facts and events involving anything mentioned
//      (events in short, after step 4: the 8 newest that someone here besides you
//      took part in), and relationships whose two sides are both in the scene (you
//      count as always there).
//   4. Related to the scene: memories that fit what is happening even though
//      nothing names them, found by meaning and by keywords (src/main/search).
//      "The old blade" finds "Kurogane, a cursed katana".
//   5. Recent story: the five newest events.
//   6. Everything else, but only when ALL of it fits, so a small world is known
//      completely. A big world sends only what the scene needs: filling the leftover
//      room with unrelated entries made a new story start with the context almost
//      half full, and left less room for the story itself before a refresh.

/** A memory needs at least this score (0 to 1) to count as related to the scene. */
export const RELATED_MIN_SCORE = 0.3
/** At most this many memories are picked as related, so they never crowd out the rest. */
export const RELATED_MAX = 12
/** At most this many events involving people in the scene (the newest ones). */
export const LINKED_EVENTS_MAX = 8

export interface PickedMemories {
  /** Lines for the "relevant right now" part (steps 1 to 5). */
  relevant: string[]
  /** Lines for the "also known" part (step 6). */
  other: string[]
  included: number
  dropped: number
  /** Every memory that was sent, in order, and why it was picked. */
  picks: PickedMemoryInfo[]
}

/** How many tokens a line costs. Passed in so the prompt builder's estimate is used. */
type Cost = (text: string) => number

/**
 * `relevance` is each memory's fit to the scene from 0 to 1, by "<kind>:<id>"
 * (see memorySearch.ts). Without it, keyword search over `sceneText` is used.
 */
export function pickMemories(
  memory: WorldMemoryView,
  sceneText: string,
  budget: number,
  cost: Cost,
  relevance?: Map<string, number>,
  /** The player's name: relationships and beliefs about them count as connected. */
  player?: string
): PickedMemories {
  const entities: MemoryRecordView[] = [...memory.characters, ...memory.locations, ...memory.factions, ...(memory.lore ?? [])]
  // Open story threads are sent in a section of their own (storyThreads.ts); resolved
  // ones are picked like other memories, so the narrator knows how they ended.
  const resolvedThreads = (memory.threads ?? []).filter((r) => r.thread?.status === 'resolved')
  const connected: MemoryRecordView[] = [
    ...memory.worldState,
    ...memory.relationships,
    ...memory.knowledge,
    ...memory.events,
    ...resolvedThreads
  ]

  // A part of a name ("Vale") only counts on its own: inside someone else's full
  // name ("Mira Vale") it is about them, not Oren and Tess Vale.
  const fullNames = memory.characters.flatMap((c) => [c.title, ...(c.keywords ?? [])]).filter((n) => /\s/.test(n.trim()))
  // A world fact that names characters ("The Ember Crown: Mira wears it") is about
  // them, so it comes in when one of them is in the scene, not on every reply: sent
  // always, it kept the most famous character in front of the narrator in every scene.
  const factNames = new Map<MemoryRecordView, string[]>()
  for (const r of memory.worldState) {
    if (r.related && r.related.length) continue
    const text = lineFor(r)
    const rest = withoutNames(text, fullNames)
    const named = memory.characters
      .filter((c) => mentions(text, [c.title, ...(c.keywords ?? [])]) || mentionsNamePart(rest, c.title))
      .map((c) => c.title)
    if (named.length) factNames.set(r, named)
  }
  const always = memory.worldState.filter((r) => (!r.related || r.related.length === 0) && !factNames.has(r))
  const partText = withoutNames(sceneText, player?.trim() ? [...fullNames, player] : fullNames)
  const mentioned = entities.filter(
    (r) => mentions(sceneText, [r.title, ...(r.keywords ?? [])]) || (r.kind === 'character' && mentionsNamePart(partText, r.title))
  )
  const mentionedNames = mentioned.map((r) => r.title.toLowerCase())
  if (player?.trim()) mentionedNames.push(player.trim().toLowerCase())
  const inScene = (name: string) => mentionedNames.includes(name.toLowerCase())
  // A relationship counts only when both sides are in the scene (or one side is you):
  // when the captain walks in, his bond with you matters, his fourteen others are already
  // in his own character entry.
  const linked = connected.filter((r) => {
    if (always.includes(r)) return false
    const aboutNames = factNames.get(r)
    if (aboutNames) return aboutNames.some(inScene)
    const names = r.related ?? []
    if (r.kind === 'relationship' && names.length >= 2) return names.filter(inScene).length >= 2
    return names.some(inScene)
  })
  // You take part in nearly every event of your own story, so for events you don't
  // count: someone else from the scene must have been there. Otherwise every event of a
  // months-long story was "connected", oldest first, and filled the room on its own.
  // Newest first, and only a handful: older ones still come when the scene is about them.
  const playerName = player?.trim().toLowerCase() ?? ''
  const linkedEvents = linked
    .filter((r) => r.kind === 'event' && (r.related ?? []).some((n) => n.toLowerCase() !== playerName && inScene(n)))
    .reverse()
  const recentEvents = memory.events.slice(-5).reverse()

  const all = [...memory.worldState, ...entities, ...memory.relationships, ...memory.knowledge, ...memory.events, ...resolvedThreads]
  const keyOf = (r: MemoryRecordView) => `${r.kind}:${r.id}`
  const scores =
    relevance ?? keywordScores(all.map((r) => ({ key: keyOf(r), text: lineFor(r) })), sceneText ? [sceneText] : [])
  const related = all
    .filter((r) => (scores.get(keyOf(r)) ?? 0) >= RELATED_MIN_SCORE)
    .sort((a, b) => (scores.get(keyOf(b)) ?? 0) - (scores.get(keyOf(a)) ?? 0))

  // The fixed order used for everything else.
  const rest: MemoryRecordView[] = [
    ...memory.worldState,
    ...memory.characters,
    ...memory.locations,
    ...memory.factions,
    ...(memory.lore ?? []),
    ...memory.relationships,
    ...memory.knowledge,
    ...[...memory.events].reverse(),
    ...resolvedThreads
  ]

  const used = new Set<MemoryRecordView>()
  const relevant: string[] = []
  const other: string[] = []
  const picks: PickedMemoryInfo[] = []
  let left = budget
  let dropped = 0
  const take = (records: MemoryRecordView[], into: string[], why: PickedMemoryInfo['why'], max = Infinity, short = false) => {
    let taken = 0
    for (const r of records) {
      if (taken >= max) break
      if (used.has(r)) continue
      used.add(r)
      const line = short ? shortLineFor(r) : lineFor(r)
      const c = cost(line)
      if (c > left) {
        dropped++
        continue // a shorter memory later on may still fit
      }
      left -= c
      taken++
      into.push(line)
      const score = scores.get(keyOf(r))
      picks.push({ id: r.id, kind: r.kind, title: r.title, why, ...(score !== undefined ? { score: Math.round(score * 100) / 100 } : {}) })
    }
  }
  take(always, relevant, 'world')
  take(mentioned, relevant, 'named')
  take(linked.filter((r) => r.kind !== 'event'), relevant, 'connected')
  // Related memories nobody named, and the newest events, go in short: enough for the narrator to know they
  // exist and fit. Once the story names them, they come in full (step 2).
  take(related, relevant, 'related', RELATED_MAX, true)
  // Events involving someone here, in short (a story event is usually short anyway).
  take(linkedEvents, relevant, 'connected', LINKED_EVENTS_MAX, true)
  take(recentEvents, relevant, 'recent', Infinity, true)
  // Everything else only if all of it fits (a small world); otherwise none of it.
  const unused = rest.filter((r) => !used.has(r))
  const restCost = unused.reduce((n, r) => n + cost(lineFor(r)), 0)
  if (restCost <= left) take(unused, other, 'other')
  else dropped += unused.length
  return { relevant, other, included: relevant.length + other.length, dropped, picks }
}

const TAGS: Record<MemoryRecordView['kind'], string> = {
  character: 'Character',
  location: 'Place',
  faction: 'Group',
  relationship: 'Relationship',
  event: 'Event',
  world_state: 'State',
  knowledge: 'Belief',
  lore: 'Lore',
  thread: 'Thread',
  bond: 'Bond',
  time: 'Time',
  rumour: 'Rumour'
}

/** One memory as one line of text for the narrator. */
export function lineFor(r: MemoryRecordView): string {
  let body = [r.body, ...r.notes].map((t) => t.trim()).filter(Boolean).join(' ')
  if (r.kind === 'knowledge' && r.subtitle.includes('not true')) body += ' (this belief is wrong)'
  if (r.kind === 'thread' && r.thread?.status === 'resolved')
    return `- [Resolved thread] ${r.title}${body ? `: ${body}` : ''}${r.thread.resolution ? ` Resolved: ${r.thread.resolution}` : ''}`
      .replace(/\s+/g, ' ')
      .trim()
  const aka = r.kind === 'character' && r.keywords?.length ? ` (also ${r.keywords.join(', ')})` : ''
  return `- [${TAGS[r.kind]}] ${r.title}${aka}${body ? `: ${body}` : ''}`.replace(/\s+/g, ' ').trim()
}

/** Longest text of a memory sent in short (step 4), in characters. */
export const SHORT_LINE_CHARS = 280

/**
 * One memory as a short line: its first sentences, up to SHORT_LINE_CHARS. Used for
 * memories that fit the scene but that nobody named, so twelve of them don't cost
 * twelve full character sheets.
 */
export function shortLineFor(r: MemoryRecordView): string {
  const full = lineFor(r)
  if (full.length <= SHORT_LINE_CHARS) return full
  const cut = full.slice(0, SHORT_LINE_CHARS)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
  return end > SHORT_LINE_CHARS / 2 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' ')).trimEnd()}...`
}

/** Words in a name that don't identify anyone on their own ("Captain Ilsa Dorne" → Ilsa, Dorne). */
const NAME_TITLES = new Set(
  'the of old young big little lady lord sir dame captain capt king queen prince princess master mistress miss mrs mr ms dr doctor father mother brother sister uncle aunt saint st elder high'.split(' ')
)

/**
 * True if the scene uses part of a character's name with a capital letter, e.g.
 * "Mira" for "Mira Vance", or "Dorne" for "Captain Ilsa Dorne". Titles such as
 * "Captain" or "Old" don't count, and neither do lowercase uses ("a mira" isn't her).
 */
export function mentionsNamePart(text: string, name: string): boolean {
  const all = name.split(/[\s,]+/).filter(Boolean)
  if (all.length < 2) return false // a one-word name is already matched in full
  const parts = all.filter((p) => p.length >= 3 && !NAME_TITLES.has(p.toLowerCase()))
  return parts.some((part) => {
    const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(text)
  })
}

/** The text with every one of these names taken out (whole words, capitals ignored). */
export function withoutNames(text: string, names: string[]): string {
  let out = text
  const sorted = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 3))].sort((a, b) => b.length - a.length)
  for (const name of sorted) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'giu'), '$1 ')
  }
  return out
}

/** True if any of the words appears in the text as a whole word (capitals ignored). */
export function mentions(text: string, words: string[]): boolean {
  if (!text) return false
  const lower = text.toLowerCase()
  return words.some((w) => {
    const word = w.trim().toLowerCase()
    if (word.length < 2) return false
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(lower)
  })
}
