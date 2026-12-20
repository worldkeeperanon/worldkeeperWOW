import type { MemoryKind } from './types'
import { changesOf, describeChanges } from './bonds'
import { describeTimeChange } from './calendar'

// The fields each kind of memory has. Both sides use this list: the main process
// to check what the AI sent, and the review screen to show editable boxes.

export interface MemoryFieldSpec {
  key: string
  label: string
  /** Must be filled in before the suggestion can be approved. */
  required?: boolean
  /** Show a bigger text box. */
  multiline?: boolean
  /** A short hint shown under the box. */
  hint?: string
}

export const MEMORY_FIELDS: Record<MemoryKind, MemoryFieldSpec[]> = {
  character: [
    { key: 'name', label: 'Name', required: true },
    { key: 'aliases', label: 'Other names', hint: 'Separate with commas.' },
    { key: 'summary', label: 'Summary', multiline: true },
    {
      key: 'original',
      label: 'Original character (OC)',
      hint: 'yes or no. OCs get an OC badge, their own total on the Overview, and the narrator is always reminded of them.'
    }
  ],
  location: [
    { key: 'name', label: 'Name', required: true },
    { key: 'type', label: 'Kind of place', hint: 'For example: city, tavern, forest.' },
    { key: 'inside', label: 'Inside', hint: 'The bigger place it is part of, if any.' },
    { key: 'summary', label: 'Summary', multiline: true }
  ],
  faction: [
    { key: 'name', label: 'Name', required: true },
    { key: 'type', label: 'Kind of group', hint: 'For example: guild, family, army.' },
    { key: 'summary', label: 'Summary', multiline: true }
  ],
  relationship: [
    { key: 'from', label: 'From', required: true, hint: 'A character or faction.' },
    { key: 'relation', label: 'Relationship', required: true, hint: 'For example: sister of, rival of, member of.' },
    { key: 'to', label: 'To', required: true, hint: 'A character or faction.' },
    { key: 'description', label: 'Details', multiline: true }
  ],
  event: [
    { key: 'title', label: 'What happened', required: true },
    { key: 'description', label: 'Details', multiline: true },
    { key: 'when', label: 'When (in the story)' },
    { key: 'where', label: 'Where', hint: 'A location name.' },
    { key: 'participants', label: 'Who took part', hint: 'Names, separated with commas.' }
  ],
  world_state: [
    { key: 'subject', label: 'About', required: true, hint: '"world", or a character, location or faction name.' },
    { key: 'key', label: 'Fact', required: true, hint: 'For example: season, ruler, health.' },
    { key: 'value', label: 'Value', required: true }
  ],
  knowledge: [
    { key: 'character', label: 'Character', required: true },
    { key: 'belief', label: 'Knows or believes', required: true, multiline: true },
    { key: 'about', label: 'About', hint: 'A name, if it is about someone or something.' },
    { key: 'accurate', label: 'Is it true?', hint: 'yes, no or unknown.' }
  ],
  lore: [
    { key: 'title', label: 'Title', required: true },
    { key: 'category', label: 'Category', hint: 'For example: history, magic, religion.' },
    { key: 'keywords', label: 'Keywords', hint: 'Words that bring this up in a story. Separate with commas.' },
    { key: 'content', label: 'Text', required: true, multiline: true }
  ],
  thread: [
    { key: 'title', label: 'Thread', required: true, hint: 'A short name, e.g. "Who sent the black letter?"' },
    { key: 'type', label: 'Kind of thread', hint: 'mystery, promise, goal, threat, secret or rumour.' },
    { key: 'description', label: 'Details', multiline: true, hint: "What is at stake, and what is known so far." },
    { key: 'involves', label: 'Involves', hint: 'Characters, places or groups, separated with commas.' },
    { key: 'status', label: 'Status', hint: 'open or resolved.' },
    { key: 'resolution', label: 'How it was resolved', multiline: true }
  ],
  bond: [
    { key: 'character', label: 'Character', required: true, hint: 'Who feels this way about you.' },
    { key: 'trust', label: 'Trust change', hint: 'For example +2 or -1. Leave empty for no change.' },
    { key: 'affection', label: 'Affection change', hint: 'For example +1 or -3.' },
    { key: 'respect', label: 'Respect change', hint: 'For example +2 or -2.' },
    { key: 'feeling', label: 'How they feel now', hint: 'A few words, e.g. "protective but wary". Empty keeps the old one.' },
    { key: 'why', label: 'Why', multiline: true }
  ],
  time: [
    { key: 'days', label: 'Days passed', hint: 'For example +1 or 3. 0 or empty = the same day.' },
    { key: 'time_of_day', label: 'Time of day now', hint: 'dawn, morning, midday, afternoon, evening, night or late night.' },
    { key: 'why', label: 'Why', multiline: true, hint: 'What in the story shows the time moving.' }
  ],
  rumour: [
    { key: 'headline', label: 'What people are saying', required: true, multiline: true },
    { key: 'type', label: 'Rumour or news', hint: 'rumour (gossip) or news (announced, printed or broadcast).' },
    { key: 'details', label: 'Details', multiline: true },
    { key: 'heard_at', label: 'Where it is heard', hint: 'For example: the tavern, the school, a news feed.' },
    { key: 'truth', label: 'Is it true?', hint: 'true, exaggerated, false or unknown. Only the narrator is told.' }
  ]
}

/** The kinds of story thread offered in the editor. Any other word is allowed too. */
export const THREAD_TYPES = ['mystery', 'promise', 'goal', 'threat', 'secret', 'rumour'] as const

/** "Resolved", "closed", "done"... become 'resolved'; anything else is 'open'. */
export function threadStatus(value: string | undefined): 'open' | 'resolved' {
  return /^(resolved|closed|done|finished|complete|completed|solved|answered|fulfilled|kept|broken|failed|over|ended)$/i.test(
    (value ?? '').trim()
  )
    ? 'resolved'
    : 'open'
}

export const MEMORY_KIND_LABELS: Record<MemoryKind, string> = {
  character: 'Character',
  location: 'Location',
  faction: 'Faction',
  relationship: 'Relationship',
  event: 'Event',
  world_state: 'World state',
  knowledge: 'Character knowledge',
  lore: 'Lore',
  thread: 'Story thread',
  bond: 'Bond',
  time: 'Time passing',
  rumour: 'Rumour'
}

export const MEMORY_KINDS = Object.keys(MEMORY_FIELDS) as MemoryKind[]

/** The table each kind is saved to. */
export const MEMORY_TABLES: Record<MemoryKind, string> = {
  character: 'characters',
  location: 'locations',
  faction: 'factions',
  relationship: 'relationships',
  event: 'events',
  world_state: 'world_state',
  knowledge: 'character_knowledge',
  lore: 'lore_entries',
  thread: 'story_threads',
  bond: 'bonds',
  time: 'chat_clock',
  rumour: 'rumours'
}

/** A one-line description of a suggestion, for lists and messages. */
export function describeFields(kind: MemoryKind, f: Record<string, string>): string {
  switch (kind) {
    case 'character':
    case 'location':
    case 'faction':
      return f.name ?? ''
    case 'relationship':
      return `${f.from ?? '?'} → ${f.relation ?? '?'} → ${f.to ?? '?'}`
    case 'event':
      return f.title ?? ''
    case 'world_state':
      return `${f.subject ?? '?'}: ${f.key ?? '?'} = ${f.value ?? '?'}`
    case 'knowledge':
      return `${f.character ?? '?'} knows: ${f.belief ?? ''}`
    case 'lore':
      return f.title ?? ''
    case 'thread':
      return `${f.title ?? ''}${threadStatus(f.status) === 'resolved' ? ' (resolved)' : ''}`
    case 'bond':
      return `${f.character ?? '?'}: ${describeChanges(changesOf(f))}${f.feeling ? ` (${f.feeling})` : ''}`
    case 'time':
      return `Time passes: ${describeTimeChange(f)}`
    case 'rumour':
      return f.headline ?? ''
  }
}

/** Kinds that belong to one chat: they are saved for that chat and deleted with it. */
export const CHAT_KINDS: MemoryKind[] = ['bond', 'time', 'rumour']

/** "true", "exaggerated", "false" or "unknown". */
export function rumourTruth(value: string | undefined): 'true' | 'exaggerated' | 'false' | 'unknown' {
  const t = (value ?? '').trim().toLowerCase()
  if (/^(true|yes|real|accurate|correct)$/.test(t)) return 'true'
  if (/^(exaggerated|half[- ]?true|partly true|partly|twisted|distorted|embellished|mixed)$/.test(t)) return 'exaggerated'
  if (/^(false|no|lie|untrue|fake|made up)$/.test(t)) return 'false'
  return 'unknown'
}

export function rumourKind(value: string | undefined): 'rumour' | 'news' {
  return /^(news|announcement|headline|report|broadcast|notice)/i.test((value ?? '').trim()) ? 'news' : 'rumour'
}

/**
 * True when an "Original character (OC)" box or a lorebook field says yes.
 * Empty means "not said", which keeps whatever the character already had.
 */
export function isOriginalYes(value: string | undefined | null): boolean {
  return /^(yes|y|true|1|oc|original)$/i.test((value ?? '').trim())
}

/** The tag's stored form: "yes", "no", or "" when nothing was said. */
export function originalFlag(value: string | undefined | null): '' | 'yes' | 'no' {
  const v = (value ?? '').trim()
  if (!v) return ''
  return isOriginalYes(v) ? 'yes' : 'no'
}
