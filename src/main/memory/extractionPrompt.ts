import type { MessageRole } from '@shared/types'
import type { ChatMessage } from '../chat/promptBuilder'
import { estimateTokens } from '../chat/promptBuilder'

// Builds the request that asks the AI to find facts in a stretch of chat.
//
// The AI is asked for JSON (a strict text format that code can read). Each fact must
// say which numbered message it came from and quote a few words from it. That quote
// is how every saved memory gets its source reference.

export interface ScanMessage {
  id: string
  role: MessageRole
  content: string
  /** For the player's messages: who they were playing when they wrote it. */
  speaker?: string | null
}

export interface KnownEntity {
  kind: 'character' | 'location' | 'faction'
  name: string
  aliases: string[]
}

export interface ExtractionInput {
  /** The character the AI plays, or null in a narrator chat. */
  characterName: string | null
  userName: string
  /** A few messages before the new ones, so the AI understands the situation. Not scanned. */
  context: ScanMessage[]
  /** The new messages to look for facts in. They are numbered #1, #2, ... in the prompt. */
  messages: ScanMessage[]
  known: KnownEntity[]
  /** Titles of story threads that are still open, so the AI can mark them resolved. */
  openThreads?: string[]
  /**
   * Characters played by the user (their personas and any name they used in this chat).
   * They are never suggested as new characters.
   */
  playerNames?: string[]
  /** How characters feel about the player in this chat so far, one line each (see bonds). */
  bonds?: string[]
  /** The chat's date and time before these messages, e.g. "evening, Monday 4 June 2018". */
  clock?: string | null
}

export const EXTRACTION_RULES = `You are the memory keeper for a fictional world that is being written as a roleplay.
Read the numbered messages and list the lasting facts about the world that they establish.

Kinds of fact (use exactly these "type" values and keys):
- {"type":"character","name":"","aliases":[""],"summary":""}        a person or creature
- {"type":"location","name":"","kind":"","inside":"","summary":""}  a place; "inside" = the bigger place it is in
- {"type":"faction","name":"","kind":"","summary":""}               a group, guild, family, nation...
- {"type":"relationship","from":"","relation":"","to":"","description":""}   between characters/factions, e.g. "sister of", "member of"
- {"type":"event","title":"","description":"","when":"","where":"","participants":[""]}   something that happened
- {"type":"world_state","subject":"","key":"","value":""}   a current fact that can change later, e.g. subject "world", key "season", value "winter"; or subject "Mira", key "health", value "wounded"
- {"type":"knowledge","character":"","belief":"","about":"","accurate":null}   what a character knows or believes; accurate = true, false or null if unknown
- {"type":"thread","title":"","kind":"","description":"","involves":[""],"status":"open","resolution":""}   a story thread: something the story has set up and should come back to later. kind = mystery (an unanswered question), promise (someone swore or agreed to do something), goal (someone is working towards something), threat (danger that is coming), secret (something hidden from someone) or rumour. Give it a short title, e.g. "Who sent the black letter?"
- {"type":"time","days":"+1","time_of_day":"morning","why":""}   time PASSING in the story: "days" = how many whole days went by (0 = still the same day), "time_of_day" = dawn, morning, midday, afternoon, evening, night or late night, as it is AFTER that message. "why" = the words that show it, e.g. "they slept at the inn".
- {"type":"bond","character":"","trust":"+1","affection":"0","respect":"-1","feeling":"","why":""}   how a character's feelings about {{user}} CHANGED in these messages. Each change is a whole number from -3 to +3 (+1 a small shift, +2 a clear one, +3 a major moment; 0 = no change). "feeling" = a few words for how they feel about {{user}} now, e.g. "grateful but wary". "why" = one short sentence.

Every fact ALSO needs:
- "message": the number of the message it comes from (e.g. 3)
- "quote": a few words (at most 15) copied exactly from that message that show the fact

Rules:
- Only include facts the messages state or clearly show. Do not guess or invent.
- Skip small talk and passing moods. Prefer facts worth remembering weeks later.
- Things in the KNOWN list already exist. Only mention them again for NEW information, using the same name.
- Use names as they appear in the story. Refer to the player as "{{user}}".
- Story threads: only real hooks the story will want to pay off, not every small question. When one of the OPEN STORY THREADS is answered, kept, broken, defeated or otherwise settled, list it again with the SAME title, "status":"resolved" and a "resolution" saying how it ended.
- Bonds are only about how a character feels about {{user}}, and only when the messages show a real shift (a kindness, a betrayal, a rescue, an insult...). Not for {{user}} themself, and not for the Narrator.
- Time: only when the messages clearly show time moving on (night falls, the next morning, hours later, three days later). One "time" fact per change, in story order. Not for flashbacks or memories.
- At most 20 facts. If there is nothing worth remembering, return {"facts":[]}.
- Reply with ONLY a JSON object of the form {"facts":[ ... ]}. No other text.`

/** Builds the messages sent to the AI. */
export function buildExtractionPrompt(input: ExtractionInput): ChatMessage[] {
  // Time passing is only asked for once the universe has a calendar (see the Calendar page).
  const rules = EXTRACTION_RULES.split('\n')
    .filter((line) => input.clock || !(line.includes('"type":"time"') || line.startsWith('- Time:')))
    .join('\n')
    .replaceAll('{{user}}', input.userName)
  const parts: string[] = []
  parts.push(
    input.characterName
      ? `In this roleplay the AI plays ${input.characterName}. The player is ${input.userName}.`
      : `In this roleplay the AI is the Narrator: it describes the world and speaks for every character except the player, ${input.userName}. ` +
          `Its messages are split into blocks labelled (Narrator) or with a character's name in brackets, e.g. (Mira); ` +
          `the label says who is speaking. The narrator itself is not a character.`
  )
  const players = [...new Set([input.userName, ...(input.playerNames ?? [])])]
  parts.push(
    `PLAYER CHARACTERS (played by the user, not by the AI): ${players.join(', ')}. ` +
      `They are already known: never list them as a new "character". Facts about them ` +
      `(relationships, world state, knowledge, events they take part in) are fine.`
  )
  if (input.known.length) {
    const lines = input.known.map(
      (k) => `- ${k.kind}: ${k.name}${k.aliases.length ? ` (also: ${k.aliases.join(', ')})` : ''}`
    )
    parts.push(`KNOWN (already saved):\n${lines.join('\n')}`)
  } else {
    parts.push('KNOWN (already saved): nothing yet.')
  }
  if (input.openThreads?.length) {
    parts.push(`OPEN STORY THREADS (already saved; list one again only if it is resolved or something important changes):\n${input.openThreads.map((t) => `- ${t}`).join('\n')}`)
  }
  if (input.bonds?.length) {
    parts.push(
      `BONDS SO FAR (how characters feel about ${input.userName} in this story; suggest only CHANGES to these):\n` +
        input.bonds.map((b) => `- ${b}`).join('\n')
    )
  }
  if (input.clock) parts.push(`STORY TIME before these messages: ${input.clock}.`)
  if (input.context.length) {
    parts.push(
      'EARLIER (already read, for context only; do not take facts from here):\n' +
        input.context.map((m) => `[${speaker(m, input)}]: ${m.content}`).join('\n\n')
    )
  }
  parts.push(
    'MESSAGES TO READ:\n' +
      input.messages.map((m, i) => `#${i + 1} [${speaker(m, input)}]: ${m.content}`).join('\n\n')
  )
  parts.push('Now reply with the JSON object.')
  return [
    { role: 'system', content: rules },
    { role: 'user', content: parts.join('\n\n') }
  ]
}

function speaker(m: ScanMessage, input: ExtractionInput): string {
  if (m.role === 'user') return m.speaker || input.userName
  if (m.role === 'assistant') return input.characterName ?? 'Narrator'
  return 'Narrator'
}

/**
 * Picks how many new messages fit into one scan. Older unscanned messages go first,
 * so a long chat is read in order over several scans.
 */
export function fitMessages(
  messages: ScanMessage[],
  budgetTokens: number
): { taken: ScanMessage[]; remaining: number } {
  const taken: ScanMessage[] = []
  let used = 0
  for (const m of messages) {
    const cost = estimateTokens(m.content) + 6
    if (taken.length > 0 && used + cost > budgetTokens) break
    used += cost
    taken.push(m)
  }
  return { taken, remaining: messages.length - taken.length }
}
