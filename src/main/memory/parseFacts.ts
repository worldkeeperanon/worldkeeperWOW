import type { MemoryFields, MemoryKind } from '@shared/types'
import { MEMORY_FIELDS, rumourKind, rumourTruth } from '@shared/memoryFields'
import { parseDaysPassed, parseTimeOfDay } from '@shared/calendar'
import { changesOf } from '@shared/bonds'
import type { ScanMessage } from './extractionPrompt'

// Turns the AI's answer into clean suggestions.
//
// Local models do not always follow instructions. They wrap JSON in ``` fences, add
// "Sure! Here are the facts:", leave trailing commas, or "think out loud" first. So the
// answer is read leniently, and then every fact is checked by plain code:
//   * it must be a known type with its required fields filled in
//   * it must point at a real message, and its quote is looked up in that message
// Anything that fails is dropped and counted, never saved.

export interface ParsedFact {
  kind: MemoryKind
  fields: MemoryFields
  reasoning: string
  sources: Array<{ messageId: string; excerpt: string; verified: boolean }>
}

export interface ParseResult {
  facts: ParsedFact[]
  dropped: number
  /** Set when the answer could not be read as JSON at all. */
  error: string | null
}

const MAX_FACTS = 40
const MAX_FIELD = 2000

/**
 * Finds and reads the JSON in an AI answer. Returns null if there is none.
 *
 * The answer may contain other text with brackets in it (for example a model that
 * "thinks out loud" first), so every { or [ is tried as a possible start, and the
 * JSON that looks most like a list of facts wins.
 */
export function extractJson(text: string): unknown {
  const t = stripThinking(text)
  const candidates: unknown[] = []
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c !== '{' && c !== '[') continue
    const end = balancedEnd(t, i)
    const slice = end > i ? t.slice(i, end + 1) : closeTruncated(t.slice(i))
    const parsed = tryParse(slice)
    if (parsed !== null && typeof parsed === 'object') {
      candidates.push(parsed)
      if (end > i) i = end // skip what was inside it
    }
  }
  if (candidates.length === 0) return null
  // Prefer something with facts in it; otherwise the biggest thing found.
  return (
    candidates.find((c) => findFactList(c).length > 0) ??
    candidates.reduce((a, b) => (JSON.stringify(b).length > JSON.stringify(a).length ? b : a))
  )
}

/** Removes "thinking" sections that some models write before the answer. */
export function stripThinking(text: string): string {
  return text
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
    .replace(/<\|channel\|?>\s*thought[\s\S]*?<\|?channel\|>/gi, '') // Gemma-style thought channel
    .replace(/^[\s\S]*?<\/think(?:ing)?>/i, '') // only a closing tag (the opening one was in the prompt)
    .replace(/```(?:json)?/gi, '')
}

/** Where the bracket starting at `start` closes, or -1 if it never does. Brackets inside strings are ignored. */
function balancedEnd(t: string, start: number): number {
  let depth = 0
  let inString = false
  for (let i = start; i < t.length; i++) {
    const c = t[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * Finds the list of facts in whatever shape the model chose:
 *   {"facts":[...]}, a bare [...], {"memories":[...]}, a single fact {...},
 *   or one list per kind: {"characters":[...], "events":[...]}.
 */
export function findFactList(json: unknown): unknown[] {
  if (Array.isArray(json)) return json.filter((x) => x && typeof x === 'object')
  if (!json || typeof json !== 'object') return []
  const obj = json as Record<string, unknown>
  if (typeof obj.type === 'string') return [obj]
  if (Array.isArray(obj.facts)) return obj.facts
  const out: unknown[] = []
  for (const [key, value] of Object.entries(obj)) {
    if (!Array.isArray(value)) continue
    // {"characters":[{name...}]}: the key says the type.
    const singular = key.toLowerCase().replace(/ies$/, 'y').replace(/s$/, '')
    for (const item of value) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      out.push(typeof rec.type === 'string' ? rec : { ...rec, type: singular })
    }
  }
  return out
}

function tryParse(s: string): unknown {
  for (const attempt of [s, s.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      return JSON.parse(attempt)
    } catch {
      // try the next repair
    }
  }
  return null
}

/**
 * If the answer was cut off (the reply length ran out), keep the complete facts:
 * cut back to the last finished object and close the brackets.
 */
function closeTruncated(s: string): string {
  const lastObject = s.lastIndexOf('}')
  if (lastObject < 0) return s
  let cut = s.slice(0, lastObject + 1)
  const stack: string[] = []
  let inString = false
  for (let i = 0; i < cut.length; i++) {
    const c = cut[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{' || c === '[') stack.push(c)
    else if (c === '}' || c === ']') stack.pop()
  }
  while (stack.length) cut += stack.pop() === '{' ? '}' : ']'
  return cut
}

const TYPE_ALIASES: Record<string, MemoryKind> = {
  character: 'character',
  person: 'character',
  npc: 'character',
  location: 'location',
  place: 'location',
  faction: 'faction',
  group: 'faction',
  organization: 'faction',
  organisation: 'faction',
  relationship: 'relationship',
  relation: 'relationship',
  event: 'event',
  world_state: 'world_state',
  worldstate: 'world_state',
  state: 'world_state',
  knowledge: 'knowledge',
  character_knowledge: 'knowledge',
  belief: 'knowledge',
  thread: 'thread',
  story_thread: 'thread',
  plot_thread: 'thread',
  plot_hook: 'thread',
  hook: 'thread',
  loose_end: 'thread',
  open_thread: 'thread',
  // A thread named by its kind, e.g. {"type":"mystery", ...}
  mystery: 'thread',
  promise: 'thread',
  goal: 'thread',
  threat: 'thread',
  secret: 'thread',
  rumour: 'thread',
  rumor: 'thread',
  quest: 'thread',
  bond: 'bond',
  bond_change: 'bond',
  feeling: 'bond',
  feelings: 'bond',
  attitude: 'bond',
  time: 'time',
  time_passes: 'time',
  time_passed: 'time',
  time_skip: 'time',
  timeskip: 'time',
  clock: 'time',
  time_of_day: 'time',
  // Rumour board items (from "Listen for rumours"; plain "rumour" in a memory scan is a story thread).
  gossip: 'rumour',
  news: 'rumour',
  rumour_board: 'rumour',
  board_rumour: 'rumour'
}

/** Reads the AI's answer and checks every fact against the messages it was given. */
export function parseFacts(answer: string, messages: ScanMessage[]): ParseResult {
  if (!answer.trim())
    return {
      facts: [],
      dropped: 0,
      error: 'The AI sent back an empty answer (if the model "thinks" first, it may have run out of reply length).'
    }
  const json = extractJson(answer)
  if (json === null) return { facts: [], dropped: 0, error: 'The AI did not answer with the expected JSON list of facts.' }
  // An empty list is a valid answer: nothing worth remembering.
  if (Array.isArray(json) && json.length === 0) return { facts: [], dropped: 0, error: null }
  if (json && typeof json === 'object' && Array.isArray((json as { facts?: unknown }).facts) && (json as { facts: unknown[] }).facts.length === 0)
    return { facts: [], dropped: 0, error: null }
  const items = findFactList(json)
  if (items.length === 0)
    return { facts: [], dropped: 0, error: 'The AI did not answer with the expected JSON list of facts.' }

  const facts: ParsedFact[] = []
  let dropped = 0
  for (const item of items.slice(0, MAX_FACTS)) {
    const fact = checkFact(item, messages)
    if (fact) facts.push(fact)
    else dropped++
  }
  dropped += Math.max(0, items.length - MAX_FACTS)
  return { facts: mergeDuplicates(facts), dropped, error: null }
}

function checkFact(item: unknown, messages: ScanMessage[]): ParsedFact | null {
  if (!item || typeof item !== 'object') return null
  const raw = item as Record<string, unknown>
  const typeWord = String(raw.type ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  const kind = TYPE_ALIASES[typeWord]
  if (!kind) return null

  // Location and faction types are called "kind" in the prompt (because "type" is taken).
  const fields: MemoryFields = {}
  for (const spec of MEMORY_FIELDS[kind]) {
    const value =
      spec.key === 'type'
        ? (raw.kind ?? raw.location_type ?? raw.faction_type ?? raw.thread_type)
        : kind === 'rumour' && spec.key === 'type'
          ? (raw.kind ?? raw.rumour_type ?? raw.category)
        : kind === 'time' && spec.key === 'days'
          ? (raw.days ?? raw.days_passed ?? raw.passed)
        : kind === 'time' && spec.key === 'time_of_day'
          ? (raw.time_of_day ?? raw.time ?? raw.now)
        : kind === 'rumour' && spec.key === 'headline'
          ? (raw.headline ?? raw.text ?? raw.rumour ?? raw.title)
        : (kind === 'bond' || kind === 'time') && spec.key === 'why'
          ? (raw.why ?? raw.reason ?? raw.reasoning)
          : kind === 'bond' && spec.key === 'character'
            ? (raw.character ?? raw.name ?? raw.from)
            : raw[spec.key]
    fields[spec.key] = toText(value, spec.key)
  }
  if (kind === 'thread') {
    if (!fields.title) fields.title = toText(raw.name ?? raw.question ?? raw.hook, 'title')
    if (!fields.type && typeWord !== 'thread' && TYPE_ALIASES[typeWord] === 'thread' && !typeWord.includes('thread') && !typeWord.includes('hook') && typeWord !== 'loose_end')
      fields.type = typeWord === 'rumor' ? 'rumour' : typeWord
    if (!fields.description) fields.description = toText(raw.details ?? raw.stakes, 'description')
    if (!fields.resolution) fields.resolution = toText(raw.resolved_by ?? raw.outcome, 'resolution')
  }
  for (const spec of MEMORY_FIELDS[kind]) {
    if (spec.required && !fields[spec.key]) return null
  }

  // A bond change with no change and no feeling says nothing.
  if (kind === 'bond') {
    const c = changesOf(fields)
    if (!c.trust && !c.affection && !c.respect && !fields.feeling) return null
  }

  // A time step that moves nothing says nothing.
  if (kind === 'time') {
    if (!parseDaysPassed(fields.days) && !parseTimeOfDay(fields.time_of_day)) return null
    fields.days = parseDaysPassed(fields.days) ? `+${parseDaysPassed(fields.days)}` : '0'
    fields.time_of_day = parseTimeOfDay(fields.time_of_day) ?? ''
  }
  if (kind === 'rumour') {
    fields.type = rumourKind(fields.type)
    fields.truth = rumourTruth(fields.truth)
  }

  const source = findSource(raw, messages)
  if (!source) return null
  return {
    kind,
    fields,
    reasoning: kind === 'bond' || kind === 'time' ? '' : toText(raw.reason ?? raw.reasoning, 'reason'),
    sources: [source]
  }
}

function toText(value: unknown, key: string): string {
  if (value === null || value === undefined) return key === 'accurate' ? 'unknown' : ''
  if (key === 'accurate') {
    if (value === true || String(value).toLowerCase() === 'true' || String(value).toLowerCase() === 'yes') return 'yes'
    if (value === false || String(value).toLowerCase() === 'false' || String(value).toLowerCase() === 'no') return 'no'
    return 'unknown'
  }
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean).join(', ').slice(0, MAX_FIELD)
  if (typeof value === 'object') return ''
  return String(value).trim().slice(0, MAX_FIELD)
}

/** Lower-case, straight quotes, single spaces: so small differences do not hide a real quote. */
export function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Works out which message a fact came from. The quote is trusted over the number:
 * if the quote is in a different message than the one named, that message is used.
 * If the quote is found nowhere, the named message is used and the excerpt is the
 * start of that message, marked unverified. With no valid number and no quote, the
 * fact has no source and is dropped.
 */
function findSource(
  raw: Record<string, unknown>,
  messages: ScanMessage[]
): { messageId: string; excerpt: string; verified: boolean } | null {
  const quote = typeof raw.quote === 'string' ? raw.quote.trim().replace(/^["'“‘]|["'”’]$/g, '') : ''
  const number = Number(String(raw.message ?? raw.source ?? '').replace(/^#/, ''))
  const named = Number.isInteger(number) && number >= 1 && number <= messages.length ? messages[number - 1] : null

  if (quote.length >= 3) {
    // Models often shorten a quote with "..." at the ends or in the middle. Each
    // remaining piece must still appear, in order, in one message.
    const pieces = normalise(quote)
      .split(/\.\.\.|…/)
      .map((p) => p.trim().replace(/^["']|["']$/g, '').trim())
      .filter((p) => p.length >= 3)
    const contains = (text: string) => {
      let from = 0
      for (const p of pieces) {
        const at = text.indexOf(p, from)
        if (at < 0) return false
        from = at + p.length
      }
      return pieces.length > 0
    }
    const order = named ? [named, ...messages.filter((m) => m !== named)] : messages
    const found = order.find((m) => contains(normalise(m.content)))
    if (found) return { messageId: found.id, excerpt: quote.slice(0, 300), verified: true }
  }
  if (!named) return null
  const start = named.content.length > 200 ? named.content.slice(0, 200).trimEnd() + '…' : named.content
  return { messageId: named.id, excerpt: start, verified: false }
}

/** The same fact twice in one answer becomes one suggestion with both sources. */
function mergeDuplicates(facts: ParsedFact[]): ParsedFact[] {
  const byKey = new Map<string, ParsedFact>()
  const out: ParsedFact[] = []
  for (const f of facts) {
    const key = f.kind + '|' + MEMORY_FIELDS[f.kind].map((s) => normalise(f.fields[s.key] ?? '')).join('|')
    const existing = byKey.get(key)
    if (existing) {
      for (const s of f.sources)
        if (!existing.sources.some((e) => e.messageId === s.messageId)) existing.sources.push(s)
      continue
    }
    byKey.set(key, f)
    out.push(f)
  }
  return out
}
