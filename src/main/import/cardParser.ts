import { inflateSync } from 'node:zlib'
import type { ImportEntryKind, ImportedCard } from '@shared/types'

// Reads character cards and lorebooks in the formats other roleplay apps export.
//
//  * Character card PNG: an ordinary picture with the card hidden inside, as
//    base64 JSON in a text chunk called "chara" (version 2) or "ccv3" (version 3).
//  * Character card JSON: version 2/3 ({ spec, data: {...} }) or the older flat
//    version 1 ({ name, description, first_mes, ... }).
//  * Lorebook JSON: a "world info" file ({ entries: { "0": {...}, ... } }) or a
//    card-style book ({ entries: [ ... ] }).
//
// Nothing here talks to the AI: these are tidy formats, so they are read directly.

export interface ParsedEntry {
  title: string
  keys: string[]
  content: string
  enabled: boolean
  suggestedKind: ImportEntryKind
  /**
   * Ready-made memory fields from a Worldkeeper-tagged lorebook (an entry's
   * extensions.worldkeeper = { kind, fields }). Needed for relationships, events,
   * world state and character knowledge, which have their own fields.
   */
  fields?: Record<string, string>
}

export interface ParsedImport {
  format: 'character card' | 'lorebook'
  /** The card or lorebook JSON, kept as the import's record. */
  rawJson: string
  card: ImportedCard | null
  entries: ParsedEntry[]
}

const MAX_ENTRIES = 1000

export function parseImportFile(fileName: string, bytes: Buffer): ParsedImport {
  const isPng = bytes.length > 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)
  let json: unknown
  if (isPng) {
    const text = readPngCard(bytes)
    if (!text) throw new Error(`"${fileName}" is a picture without a character card inside.`)
    json = parseJson(text, fileName)
  } else {
    json = parseJson(bytes.toString('utf8').replace(/^﻿/, ''), fileName)
  }
  return interpret(json, fileName)
}

// ------------------------------------------------------------------ PNG

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Finds the card text inside a PNG. Version 3 ("ccv3") wins over version 2 ("chara"). */
export function readPngCard(png: Buffer): string | null {
  const found = new Map<string, string>()
  let offset = 8
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    const start = offset + 8
    const end = start + length
    if (end > png.length) break
    const data = png.subarray(start, end)
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const chunk = readTextChunk(type, data)
      if (chunk) found.set(chunk.keyword.toLowerCase(), chunk.text)
    }
    if (type === 'IEND') break
    offset = end + 4 // skip the CRC
  }
  const value = found.get('ccv3') ?? found.get('chara')
  if (!value) return null
  const trimmed = value.trim()
  if (trimmed.startsWith('{')) return trimmed // some tools store plain JSON
  return Buffer.from(trimmed, 'base64').toString('utf8')
}

function readTextChunk(type: string, data: Buffer): { keyword: string; text: string } | null {
  const zero = data.indexOf(0)
  if (zero <= 0) return null
  const keyword = data.toString('latin1', 0, zero)
  try {
    if (type === 'tEXt') return { keyword, text: data.toString('latin1', zero + 1) }
    if (type === 'zTXt') return { keyword, text: inflateSync(data.subarray(zero + 2)).toString('latin1') }
    // iTXt: keyword \0 compressed? method langTag \0 translatedKeyword \0 text
    const compressed = data[zero + 1] === 1
    let p = zero + 3
    p = data.indexOf(0, p) + 1 // language tag
    p = data.indexOf(0, p) + 1 // translated keyword
    if (p <= 0) return null
    const body = data.subarray(p)
    return { keyword, text: (compressed ? inflateSync(body) : body).toString('utf8') }
  } catch {
    return null
  }
}

// ------------------------------------------------------------------ JSON

function parseJson(text: string, fileName: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`"${fileName}" is not a character card or lorebook (it is not valid JSON).`)
  }
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

function interpret(json: unknown, fileName: string): ParsedImport {
  if (!isObj(json)) throw new Error(`"${fileName}" is not a character card or lorebook.`)
  const rawJson = JSON.stringify(json)

  // Version 2 / 3 card: { spec: "chara_card_v2", data: { ... } }
  const data = isObj(json.data) && (str(json.spec).startsWith('chara_card') || 'name' in json.data) ? json.data : null
  const flat = data ?? json
  const name = str(flat.name) || str(flat.char_name)
  const looksLikeCard =
    !!name && ['description', 'first_mes', 'personality', 'scenario', 'char_persona', 'char_greeting'].some((k) => k in flat)

  if (looksLikeCard) {
    // {{char}} is left in: it means "the narrator" for a world card, or the name for a character.
    const fill = (t: string) => t.replace(/<BOT>/gi, '{{char}}').replace(/<USER>/gi, '{{user}}').trim()
    const card: ImportedCard = {
      name: name.trim(),
      description: fill(str(flat.description) || str(flat.char_persona)),
      personality: fill(str(flat.personality)),
      scenario: fill(str(flat.scenario) || str(flat.world_scenario)),
      firstMessage: fill(str(flat.first_mes) || str(flat.char_greeting)),
      systemPrompt: fill(str(flat.system_prompt))
    }
    const book = isObj(flat.character_book) ? flat.character_book : null
    return { format: 'character card', rawJson, card, entries: book ? readEntries(book.entries) : [] }
  }

  if ('entries' in json) {
    const entries = readEntries(json.entries)
    if (entries.length === 0) throw new Error(`"${fileName}" is a lorebook with no entries in it.`)
    return { format: 'lorebook', rawJson, card: null, entries }
  }

  throw new Error(`"${fileName}" is not a character card or lorebook that Worldkeeper knows how to read.`)
}

/** Lorebook entries come as an array or as an object keyed by number. */
function readEntries(raw: unknown): ParsedEntry[] {
  const list = Array.isArray(raw) ? raw : isObj(raw) ? Object.values(raw) : []
  const out: ParsedEntry[] = []
  for (const e of list) {
    if (!isObj(e)) continue
    const content = (str(e.content) || str(e.text) || str(e.entry)).trim()
    if (!content) continue
    const keys = [...toList(e.keys), ...toList(e.key), ...toList(e.keysecondary), ...toList(e.secondary_keys)]
      .map((k) => k.trim())
      .filter((k, i, all) => k && all.indexOf(k) === i)
    const title = (str(e.comment) || str(e.name) || str(e.displayName) || keys[0] || content.slice(0, 40)).trim()
    const enabled = e.enabled === false || e.disable === true || e.disabled === true ? false : true
    const tag = readTag(e)
    out.push({
      title,
      keys,
      content,
      enabled,
      suggestedKind: tag?.kind ?? guessKind(title, content),
      ...(tag?.fields ? { fields: tag.fields } : {})
    })
    if (out.length >= MAX_ENTRIES) break
  }
  return out
}

const TAGGABLE: ImportEntryKind[] = ['lore', 'character', 'location', 'faction', 'relationship', 'event', 'world_state', 'knowledge']

/**
 * A lorebook made for Worldkeeper can say what each entry is:
 * "extensions": { "worldkeeper": { "kind": "event", "fields": { "title": "...", ... } } }.
 * Other apps ignore it. Unknown kinds fall back to the usual guess.
 */
function readTag(e: Obj): { kind: ImportEntryKind; fields?: Record<string, string> } | null {
  const ext = isObj(e.extensions) ? e.extensions : null
  const wk = ext && isObj(ext.worldkeeper) ? ext.worldkeeper : null
  if (!wk) return null
  const kind = str(wk.kind) as ImportEntryKind
  if (!TAGGABLE.includes(kind)) return null
  if (!isObj(wk.fields)) return { kind }
  const fields: Record<string, string> = {}
  for (const [k, v] of Object.entries(wk.fields)) if (typeof v === 'string') fields[k] = v
  return { kind, fields }
}

function toList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((k): k is string => typeof k === 'string')
  if (typeof v === 'string') return v.split(',')
  return []
}

/**
 * A rough guess at what an entry describes, so the import window starts sensibly.
 * Character sheets usually have fields like "Age:", "Appearance:" or "Personality:".
 */
export function guessKind(title: string, content: string): ImportEntryKind {
  const sheetFields = (content.match(/\b(age|gender|sex|appearance|personality|species|occupation|height|likes|dislikes)\s*[:=]/gi) ?? [])
    .length
  if (sheetFields >= 2) return 'character'
  if (/\b(he|she|they) (is|was|has)\b/i.test(content.slice(0, 200)) && /^[\p{Lu}][\p{L}'’-]+( [\p{Lu}][\p{L}'’-]+){0,3}$/u.test(title))
    return 'character'
  if (/\b(city|town|village|kingdom|castle|forest|district|school|academy|temple|island|realm)\b/i.test(title)) return 'location'
  if (/\b(clan|guild|order|faction|family|house|army|council|church|cult|organi[sz]ation)\b/i.test(title)) return 'faction'
  return 'lore'
}
