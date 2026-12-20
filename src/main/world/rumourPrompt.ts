import type { ChatMessage } from '../chat/promptBuilder'
import type { ScanMessage } from '../memory/extractionPrompt'

// "Listen for rumours": asks the AI what people in the world are saying about what
// has happened in a chat lately. Unlike Find memories, this IS creative: rumours can
// be wrong or exaggerated. But each one must still point at the message whose events
// it reacts to, so it has a source like every other memory, and you approve it first.

export interface RumourPromptInput {
  universeName: string
  /** The universe's premise / overview, shortened. */
  world: string
  userName: string
  /** The newest messages, numbered #1, #2... in the prompt. */
  messages: ScanMessage[]
  /** Rumours already going round, so the AI does not repeat them. */
  existing: string[]
  /** The story's date and time, if the universe has a calendar. */
  clock: string | null
  /** How many to ask for. */
  count: number
}

export function buildRumourPrompt(input: RumourPromptInput): ChatMessage[] {
  const user = input.userName
  const rules = `You write the gossip and news of a fictional world that is being told as an interactive story.
Read the story so far and write what ordinary people in the world are saying about what has happened lately: in taverns, schools, markets, offices, group chats, news feeds or wherever fits this world.

Write ${input.count} items. Mix them:
- Most should react to things ${user} did or that happened around them in the messages.
- Some can be true, some exaggerated, some wrong (people mishear and embellish).
- At most one can be news from elsewhere in the world that fits the story's mood.
- "news" = announced, printed or broadcast; "rumour" = gossip passed person to person.
- Keep each headline to one sentence, in the voice of someone passing it on.

Reply with ONLY a JSON object:
{"rumours":[{"type":"gossip","kind":"rumour","headline":"","details":"","heard_at":"","truth":"exaggerated","message":3,"quote":""}]}
- "kind": rumour or news
- "details": one or two sentences more (who is saying it, what they think it means)
- "heard_at": where it is going round, e.g. "the Rusty Anchor", "the school corridors", "a city news feed"
- "truth": true, exaggerated, false or unknown (only the narrator will see this)
- "message": the number of the message whose events it reacts to (for news from elsewhere, the newest message)
- "quote": a few words (at most 15) copied exactly from that message`

  const parts: string[] = []
  parts.push(`WORLD: ${input.universeName}${input.world.trim() ? `\n${input.world.trim()}` : ''}`)
  parts.push(`The player's character is ${user}.`)
  if (input.clock) parts.push(`STORY TIME NOW: ${input.clock}.`)
  if (input.existing.length)
    parts.push(`ALREADY GOING ROUND (do not repeat these):\n${input.existing.map((e) => `- ${e}`).join('\n')}`)
  parts.push(
    'STORY SO FAR (newest last):\n' +
      input.messages.map((m, i) => `#${i + 1} [${m.role === 'user' ? m.speaker || user : 'Story'}]: ${m.content}`).join('\n\n')
  )
  parts.push('Now reply with the JSON object.')
  return [
    { role: 'system', content: rules },
    { role: 'user', content: parts.join('\n\n') }
  ]
}

/** Gives every item the rumour board's type, so the shared fact reader treats it as a rumour. */
export function asBoardItems(json: unknown): unknown {
  const list = Array.isArray(json)
    ? json
    : json && typeof json === 'object'
      ? (Object.values(json as Record<string, unknown>).find((v) => Array.isArray(v)) as unknown[] | undefined) ?? [json]
      : []
  return {
    facts: list
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => ({ ...x, kind: x.kind ?? (x.type === 'news' ? 'news' : 'rumour'), type: 'rumour_board' }))
  }
}
