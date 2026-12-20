import type { ChatMessage } from '../chat/promptBuilder'
import { estimateTokens } from '../chat/promptBuilder'
import { stripThinking } from '../memory/parseFacts'

// Builds the request that asks the AI to write (or update) the "Story so far"
// summary used after a context rollover.
//
// The summary is written for the AI, not for a reader: what matters is that the
// next reply can carry on the scene exactly where it was. So it asks first for the
// immediate scene (where everyone is, what was just said, what is unfinished), and
// only then for the longer story.

export interface SummaryMessage {
  /** Who wrote it: the player's name, "Narrator", or a character's name. */
  speaker: string
  content: string
}

export interface SummaryInput {
  universeName: string
  userName: string
  /** The summary this one continues, if the chat was refreshed before. */
  previousSummary: string | null
  /** The messages to fold into the summary, oldest first. */
  messages: SummaryMessage[]
  /**
   * About how many words the whole notes may use. In a story that goes on for weeks,
   * the notes would otherwise grow with every refresh until they crowd out the story
   * (and get cut off at the reply limit, losing the newest events).
   */
  maxWords?: number
  /** Set when the last try was cut off at the reply limit: asks for shorter notes. */
  tooLong?: boolean
}

export const SUMMARY_HEADINGS = [
  'Current scene',
  'Characters present',
  'Ongoing conversation',
  'Unresolved actions',
  'Current circumstances',
  'Story so far'
] as const

export function buildSummaryPrompt(input: SummaryInput): ChatMessage[] {
  const system = [
    `You keep the continuity notes for an ongoing interactive story set in the world of "${input.universeName}". ` +
      `${input.userName} is played by the user; the narrator voices everyone else.`,
    'Older messages are about to be removed from what the storyteller can see. Your notes replace them, ' +
      'so the story must be able to continue from your notes and the newest messages without anything feeling lost.',
    'Write the notes under exactly these headings, in this order:',
    '## Current scene: where and when it is right now, the mood, what is happening at this moment.',
    '## Characters present: everyone in the scene, where each one is and what they are doing, their state (injuries, mood, what they hold or wear).',
    '## Ongoing conversation: what is being discussed right now, the last important things said (short quotes are fine), questions that have not been answered.',
    '## Unresolved actions: things started but not finished, promises, plans, threats, anything someone is about to do.',
    '## Current circumstances: other facts that matter now (time of day, weather, travel, who knows what, items, deals).',
    '## Story so far: the important earlier events, in order, briefly.',
    'Rules:',
    '- Only write what the messages and the previous notes say. Do not invent.',
    `- Never decide what ${input.userName} does, thinks or feels beyond what was written.`,
    '- Keep names exactly as they appear.',
    '- When a newer message changes something in the previous notes, keep the newer version.',
    '- Be compact: short lines and bullet points, no introduction and no closing remarks.',
    ...(input.maxWords ? lengthRules(input.maxWords) : [])
  ].join('\n')

  const parts: string[] = []
  parts.push(
    input.previousSummary?.trim()
      ? `PREVIOUS NOTES (update these):\n${input.previousSummary.trim()}`
      : 'PREVIOUS NOTES: none yet, this is the start of the story.'
  )
  parts.push(`MESSAGES TO ADD:\n${input.messages.map(formatMessage).join('\n\n')}`)
  if (input.tooLong && input.maxWords)
    parts.push(
      `Your last notes were too long and got cut off. Write them again, shorter: at most ${input.maxWords} words in all. ` +
        'Merge older events in "Story so far" into fewer, shorter lines.'
    )
  parts.push('Write the updated notes now, starting with "## Current scene".')
  return [
    { role: 'system', content: system },
    { role: 'user', content: parts.join('\n\n') }
  ]
}

/** The rules that keep the notes from growing without end in a long story. */
function lengthRules(maxWords: number): string[] {
  return [
    `- Keep the whole notes under about ${maxWords} words. The first five headings are about NOW: replace what is no longer true instead of adding to it.`,
    '- "Story so far" grows with the story, so keep it in proportion: the newest events in some detail, older ones merged into fewer, shorter lines. ' +
      'Keep what still matters later (promises, secrets, gifts, injuries, who knows what, how relationships changed) and drop passing details.',
    '- Never drop an earlier event completely if it set up something still open; shorten it instead.'
  ]
}

/**
 * About how many words the notes may use: a twelfth of the context, and never more
 * than about two thirds of the reply limit (a thinking model spends part of it thinking).
 * 32k context with a 4096 helper length: about 1,750 words.
 */
export function summaryWordTarget(contextTokens: number, replyTokens: number): number {
  const tokens = Math.min(contextTokens / 12, replyTokens * 0.6)
  return Math.max(150, Math.round((tokens * 0.75) / 10) * 10)
}

export function formatMessage(m: SummaryMessage): string {
  return `[${m.speaker}]\n${m.content.trim()}`
}

/**
 * Splits the messages into pieces that each fit `budgetTokens`, keeping their order.
 * A long stretch of chat is then summed up piece by piece, each piece updating the
 * notes from the one before.
 */
export function chunkMessages(messages: SummaryMessage[], budgetTokens: number): SummaryMessage[][] {
  const chunks: SummaryMessage[][] = []
  let current: SummaryMessage[] = []
  let used = 0
  for (const m of messages) {
    const cost = estimateTokens(formatMessage(m))
    if (current.length > 0 && used + cost > budgetTokens) {
      chunks.push(current)
      current = []
      used = 0
    }
    current.push(m)
    used += cost
  }
  if (current.length) chunks.push(current)
  return chunks
}

/** Tidies the AI's answer. Returns '' if nothing usable is left. */
export function cleanSummary(answer: string): string {
  let text = stripThinking(answer).trim()
  // Drop any chatter before the first heading ("Sure! Here are the notes:").
  const first = text.search(/^#{1,3}\s*\S/m)
  if (first > 0) text = text.slice(first)
  return text.trim()
}
