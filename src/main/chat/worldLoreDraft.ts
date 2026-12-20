import type { NarratorProfile, WorldLoreDraft, WorldLoreField, WorldMemoryView } from '@shared/types'
import { extractJson } from '../memory/parseFacts'
import { lineFor } from './memoryPicker'
import { estimateTokens, WORLD_LORE_PARTS, type ChatMessage } from './promptBuilder'

// "Fill in with AI" for the World & lore section.
//
// The AI is asked to write the parts that are still empty, from what is already
// known: the universe's name and description, the parts you wrote, and saved
// memories. If the world comes from a story the model knows (a book, game or
// anime), it may use that knowledge too.
//
// The answer only fills the form on the Narrator page. Nothing is saved until you
// press Save narrator, so the AI never changes the world without your approval.

const GUIDE: Record<WorldLoreField, string> = {
  premise: 'what this world is in a few sentences: the big picture, the central situation or conflict, what makes it special',
  setting: 'where and when: era, key places and geography, technology level, what everyday life looks like',
  tone: 'genre, mood and themes; what kind of stories happen here',
  rules: 'how magic, powers, technology, religion or society work; limits, costs and what is impossible',
  lore: 'important history, legends, famous people, organisations and facts that people living in this world would know'
}

export interface DraftInput {
  universeName: string
  universeDescription: string
  current: NarratorProfile
  memory: WorldMemoryView | null
  /** Room for known memories, in tokens. */
  memoryBudget: number
}

/** The parts the AI should write: the empty ones, or all of them if none are empty. */
export function fieldsToDraft(current: NarratorProfile): WorldLoreField[] {
  const empty = WORLD_LORE_PARTS.filter(([key]) => !current[key].trim()).map(([key]) => key)
  return empty.length ? empty : WORLD_LORE_PARTS.map(([key]) => key)
}

export function buildDraftPrompt(input: DraftInput): ChatMessage[] {
  const wanted = fieldsToDraft(input.current)
  const known: string[] = [`Name of the world: ${input.universeName}`]
  if (input.universeDescription.trim()) known.push(`Short description: ${input.universeDescription.trim()}`)
  for (const [key, heading] of WORLD_LORE_PARTS) {
    const text = input.current[key].trim()
    if (text && !wanted.includes(key)) known.push(`${heading} (already written):\n${text}`)
  }
  if (input.memory) {
    const records = [
      ...(input.memory.lore ?? []),
      ...input.memory.worldState,
      ...input.memory.factions,
      ...input.memory.locations,
      ...input.memory.characters
    ]
    const lines: string[] = []
    let left = input.memoryBudget
    for (const r of records) {
      const line = lineFor(r)
      const cost = estimateTokens(line) - 3
      if (cost > left) continue
      left -= cost
      lines.push(line)
    }
    if (lines.length) known.push(`Facts already saved about this world:\n${lines.join('\n')}`)
  }

  const keys = wanted.map((k) => `  "${k}": "..."`).join(',\n')
  const system = [
    'You help a writer prepare the world bible for an interactive story. A narrator AI will read it before every reply, so it must be clear, concrete and useful for storytelling.',
    'If the name or description refers to an existing book, game, film, anime or other fiction that you know, use its real canon faithfully. Otherwise invent details that fit everything given, and never contradict it.',
    'Write in plain prose or short lines, in English unless the given text uses another language. Each part should be about 60 to 180 words. Do not describe the player\'s own character.',
    '',
    'Write these parts:',
    ...wanted.map((k) => `- ${k}: ${GUIDE[k]}`),
    '',
    'Answer with only a JSON object, no other text:',
    `{\n${keys}\n}`
  ].join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: known.join('\n\n') }
  ]
}

/** Reads the AI's answer. Text that is not JSON is rejected with a readable message. */
export function parseDraft(answer: string, wanted: WorldLoreField[]): WorldLoreDraft {
  const json = extractJson(answer)
  const object = Array.isArray(json) ? json.find((x) => x && typeof x === 'object' && !Array.isArray(x)) : json
  if (!object || typeof object !== 'object') {
    const preview = answer.trim().slice(0, 160)
    throw new Error(`The AI's answer could not be read${preview ? `: "${preview}${answer.trim().length > 160 ? '…' : ''}"` : ' (it was empty)'}`)
  }
  // Models sometimes use the headings as keys ("Rules & powers") or other casing.
  const byKey = new Map<string, unknown>()
  for (const [k, v] of Object.entries(object as Record<string, unknown>)) byKey.set(simplify(k), v)
  const aliases: Record<WorldLoreField, string[]> = {
    premise: ['premise', 'overview', 'summary'],
    setting: ['setting', 'place', 'places', 'world'],
    tone: ['tone', 'toneandthemes', 'themes', 'mood'],
    rules: ['rules', 'rulesandpowers', 'powers', 'magic', 'systems'],
    lore: ['lore', 'keyloreandhistory', 'history', 'keylore']
  }
  const draft: WorldLoreDraft = {}
  for (const field of wanted) {
    const value = aliases[field].map((a) => byKey.get(a)).find((v) => v !== undefined)
    const text = toText(value)
    if (text) draft[field] = text
  }
  if (Object.keys(draft).length === 0) throw new Error('The AI answered, but without any of the World & lore parts. Try again.')
  return draft
}

function simplify(key: string): string {
  return key.toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '')
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? `- ${v.trim()}` : '')).filter(Boolean).join('\n')
  return ''
}
