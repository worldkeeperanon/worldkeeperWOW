import { interludeNote } from './interludes'
import type { CharacterCard, MessageRole, NarratorProfile, PickedMemoryInfo, PromptPart, WorldMemoryView } from '@shared/types'
import { mentions, pickMemories } from './memoryPicker'
import { threadSection } from './storyThreads'
import { narrationStyleText } from '@shared/narratorPresets'
import { BOND_SCALES, describeScore } from '@shared/bonds'
import { isNarratorLabel, labelOf, parseNarration } from '@shared/narration'

/** One message in the format OpenAI-compatible servers expect. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface PromptInput {
  character: CharacterCard
  userName: string
  /** The conversation so far, oldest first. */
  history: Array<{ role: MessageRole; content: string }>
  /** How much the model can read at once, in tokens. */
  contextTokens: number
  /** Room kept free for the reply (plus any safety margin), in tokens. */
  maxTokens: number
  /** The "Story so far" summary of older messages, if the context was refreshed. */
  continuity?: string | null
}

export interface BuiltPrompt {
  messages: ChatMessage[]
  /** How many history messages were left out because they did not fit. */
  droppedMessages: number
  /** Estimated size of the prompt if no history were left out, in tokens. */
  fullTokens: number
  /** The parts of the system message and their sizes, for Prompt preview. */
  parts: PromptPart[]
}

/** Collects the parts of a system message with a label each, for Prompt preview. */
class Sections {
  readonly list: Array<{ label: string; text: string }> = []
  add(label: string, text: string | null | undefined): void {
    if (text) this.list.push({ label, text })
  }
  get text(): string {
    return this.list.map((p) => p.text).join('\n\n')
  }
  /** Each part's size; parts with the same label are added together. */
  parts(): PromptPart[] {
    const out: PromptPart[] = []
    for (const p of this.list) {
      const tokens = Math.ceil((p.text.length + 2) / 3.5)
      const same = out.find((o) => o.label === p.label)
      if (same) same.tokens += tokens
      else out.push({ label: p.label, tokens })
    }
    return out
  }
}

/**
 * A rough token count. Real tokenizers differ per model, but English text averages
 * about 4 characters per token; using 3.5 errs on the safe side so we rarely overflow.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5) + 4 // +4 for the per-message overhead
}

/** Character cards often use {{char}} and {{user}} placeholders. */
export function fillPlaceholders(text: string, charName: string, userName: string): string {
  return text.replace(/\{\{char\}\}/gi, charName).replace(/\{\{user\}\}/gi, userName)
}

/**
 * Turns a character card and chat history into the list of messages sent to the AI.
 *
 * 1. A "system" message describes the character and the rules of the roleplay.
 * 2. The chat history follows. If it is too long for the context size, the OLDEST
 *    messages are left out first. The newest message is always kept.
 */
export function buildPrompt(input: PromptInput): BuiltPrompt {
  const { character, userName } = input
  const fill = (t: string) => fillPlaceholders(t, character.name, userName)

  const sections = new Sections()
  sections.add(
    'Instructions',
    `You are ${character.name} in an ongoing roleplay with ${userName}. ` +
      `Stay in character and write only ${character.name}'s replies. ` +
      `Never write ${userName}'s words or actions.`
  )
  if (character.description) sections.add('Character card', `Description of ${character.name}:\n${fill(character.description)}`)
  if (character.personality) sections.add('Character card', `Personality:\n${fill(character.personality)}`)
  if (character.scenario) sections.add('Character card', `Scenario:\n${fill(character.scenario)}`)
  if (character.exampleDialogue)
    sections.add('Character card', `Example of how ${character.name} talks:\n${fill(character.exampleDialogue)}`)
  if (input.continuity?.trim()) sections.add('Story so far', continuitySection(input.continuity))
  const system: ChatMessage = { role: 'system', content: sections.text }
  return { ...fitHistory(system, input.history, input.contextTokens, input.maxTokens), parts: sections.parts() }
}

/** Keeps as much recent history as fits after the system message. */
function fitHistory(
  system: ChatMessage,
  history: Array<{ role: MessageRole; content: string }>,
  contextTokens: number,
  maxTokens: number
): Omit<BuiltPrompt, 'parts'> {
  const systemCost = estimateTokens(system.content)
  let budget = contextTokens - maxTokens - systemCost
  const fullTokens = systemCost + history.reduce((n, m) => n + estimateTokens(m.content), 0)
  const kept: ChatMessage[] = []
  for (let i = history.length - 1; i >= 0; i--) {
    const message = toChatMessage(history[i])
    const cost = estimateTokens(message.content)
    // Always keep the newest message, even if it alone is too long.
    if (kept.length > 0 && cost > budget) break
    budget -= cost
    kept.unshift(message)
  }
  return { messages: [system, ...kept], droppedMessages: history.length - kept.length, fullTokens }
}

/**
 * The summary goes at the end of the system message, after the memories, so it is
 * the last thing the AI reads before the recent messages it continues from.
 */
export function continuitySection(summary: string): string {
  return (
    'Story so far (a summary of earlier messages, which are no longer shown to you; ' +
    'continue seamlessly from it and the messages that follow):\n' +
    summary.trim()
  )
}

/** Headings of the "Story so far" notes that describe the story's past, not the scene now. */
const PAST_HEADINGS = /^(story so far|earlier story|long ago|earlier chapters?)\b/i

/**
 * The parts of the "Story so far" notes that describe the scene right now (Current
 * scene, Characters present, Ongoing conversation...), without the long history.
 * Notes without headings (edited by hand) count from their end, which is the newest part.
 */
export function sceneNotes(summary: string | null | undefined): string {
  const text = summary?.trim() ?? ''
  if (!text) return ''
  const parts = text.split(/^(?=#{1,3}\s*\S)/m)
  const headed = parts.filter((p) => /^#{1,3}\s*\S/.test(p))
  if (headed.length === 0) return text.length > SCENE_NOTES_CHARS ? text.slice(-SCENE_NOTES_CHARS) : text
  return headed
    .filter((p) => !PAST_HEADINGS.test(p.replace(/^#{1,3}\s*/, '')))
    .join('')
    .trim()
}

/** How much of hand-written notes (no headings) counts as the scene. */
export const SCENE_NOTES_CHARS = 1500

// ------------------------------------------------------------------ narrator

export interface NarratorPromptInput {
  universeName: string
  /** The description typed when the universe was created. */
  universeDescription: string
  narrator: NarratorProfile
  userName: string
  userPersona: string
  /** Approved memories, or null when the narrator should not be given them. */
  memory: WorldMemoryView | null
  /** speaker = who you were playing when you wrote that message, if it may differ from userName. */
  history: Array<{ role: MessageRole; content: string; speaker?: string; interlude?: string }>
  contextTokens: number
  maxTokens: number
  /** The "Story so far" summary of older messages, if the context was refreshed. */
  continuity?: string | null
  /** How well each memory fits the scene (meaning + keyword search), by "<kind>:<id>". */
  relevance?: Map<string, number>
  /**
   * Characters who have expression pictures, and which expressions. When given, the
   * narrator is asked to tag their labels, like (Mira) [angry], so the chat can show
   * the matching picture.
   */
  expressions?: Array<{ name: string; labels: string[] }>
  /** How characters feel about the player in this chat (the relationship tracker). */
  bonds?: Array<{ name: string; trust: number; affection: number; respect: number; feeling: string }>
  /** The story's date, time of day and nearby festivals (see world/clockRepository.ts). */
  clock?: string | null
  /** What people are saying: the rumour board (see world/rumourRepository.ts). */
  rumours?: string | null
  /** Characters with more than one outfit, so the narrator can tag a change of clothes (see shared/outfits.ts). */
  outfits?: Array<{ name: string; outfits: string[] }>
  /** Characters tagged as original characters (OCs), so the narrator never forgets them. */
  originals?: Array<{ name: string; summary: string }>
  /** Canon characters from the player's own place, with who they are (see castHint.ts localCast). */
  localCanon?: Array<{ name: string; blurb: string }>
}

export interface BuiltNarratorPrompt extends BuiltPrompt {
  /** How many saved memories were given to the narrator. */
  memoriesIncluded: number
  /** How many were left out because the context was full. */
  memoriesDropped: number
  /** Which memories were sent, and why. */
  memoryPicks: PickedMemoryInfo[]
}

/**
 * The prompt for a narrator chat. The AI voices the world and everyone in it,
 * except the player, and writes in labelled blocks:
 *
 *   (Narrator)
 *   The rain thickens as the gates close behind you.
 *
 *   (Mira)
 *   (She pulls her hood up)
 *   "We should not be out here after dark."
 *
 * The labels are what the chat screen uses to show each speaker in their own colour.
 */
export function buildNarratorPrompt(input: NarratorPromptInput): BuiltNarratorPrompt {
  const user = input.userName
  const fill = (t: string) => fillPlaceholders(t, 'Narrator', user)
  const sections = new Sections()
  sections.add(
    'Instructions',
    `You are the Narrator of an ongoing interactive story set in the world of "${input.universeName}". ` +
      `You are the voice of the world itself: you describe places, events and the passing of time, ` +
      `and you speak and act for every character in the story. ` +
      `The only exception is ${user}, who is played by the user. ` +
      `Never write ${user}'s words, actions, thoughts or decisions; describe how the world reacts to them, ` +
      `then stop at a moment where ${user} can respond. ` +
      `When ${user}'s message or the story so far describes someone without naming them (for example "a white-haired woman with a giant axe"), ` +
      `keep that description: same gender, same looks. Then check the Appearance and Abilities of the characters in your memories. ` +
      `If one character clearly fits (gender, hair, signature weapon or power; near shades like white, silver or grey count as a match), ` +
      `it IS that character: name them and play them from their first line. Do not pick the most famous character with that hair colour ` +
      `if the gender or other details don't fit them. Only keep the person an unnamed stranger when nobody fits, or when several characters fit equally well.`
  )
  sections.add('Instructions', sceneCastRule(user))
  sections.add(
    'Instructions',
    [
      'Write your reply as labelled blocks, separated by a blank line:',
      '- Narration starts with the line (Narrator).',
      '- When a character speaks, start a block with their name in brackets, e.g. (Mira). On the next line you may put a short action in brackets, then their words in double quotes.',
      `- Use each character's real name in the label. Never write a block for ${user}.`,
      '- Several characters may speak in one reply, and narration can come between them.',
      '',
      'Example:',
      '(Narrator)',
      'The rain thickens as the gates close behind you.',
      '',
      '(Mira)',
      '(She pulls her hood up and glances back)',
      '"We should not be out here after dark."'
    ].join('\n')
  )
  sections.add('Expression tags', expressionSection(input.expressions ?? [], user))
  sections.add('Outfits', outfitSection(input.outfits ?? [], user, input.history.slice(-SCENE_MESSAGES).map((m) => m.content).join('\n')))
  sections.add('World & lore', worldLoreSection(input.universeName, input.universeDescription, input.narrator, fill))
  sections.add('Narration style', narrationStyleSection(input.narrator, fill))
  sections.add('Original characters', originalsSection(input.originals ?? [], user))
  sections.add('Rest of the cast', localCanonSection(input.localCanon ?? [], user))
  sections.add(
    'You (your persona)',
    input.userPersona.trim()
      ? `${user} (played by the user):\n${fill(input.userPersona.trim())}`
      : `${user} is played by the user.`
  )
  sections.add('Bonds', bondsSection(input.bonds ?? [], user))
  sections.add('Date & time', input.clock ?? null)
  sections.add('Rumours', input.rumours ?? null)

  // Saved memories: up to about a third of the room left for the chat, picked by
  // what the scene is about (see memoryPicker.ts).
  let memoriesIncluded = 0
  let memoriesDropped = 0
  let memoryPicks: PickedMemoryInfo[] = []
  let threads: ReturnType<typeof threadSection> = null
  if (input.memory) {
    const base = sections.text
    // The summary is added after the memories, so its room is set aside first.
    const summaryCost = input.continuity?.trim() ? estimateTokens(continuitySection(input.continuity)) : 0
    let room = input.contextTokens - input.maxTokens - estimateTokens(base) - summaryCost
    // Open story threads are always sent (up to a sixth of the room), so set them aside next.
    const recent = input.history.slice(-SCENE_MESSAGES).map((m) => m.content).join('\n')
    threads = threadSection(input.memory.threads ?? [], recent, input.history.length, SCENE_MESSAGES, Math.max(0, Math.floor(room / 6)), (line) => estimateTokens(line) - 3)
    if (threads) room -= estimateTokens(threads.text)
    const budget = Math.max(0, Math.floor(room / 3) - estimateTokens(MEMORY_HEADER) - 20)
    // The scene is the story so far and the newest messages. Your persona is left out on
    // purpose: it names everyone you know, and that brought all of them in on every reply
    // (16 full character entries at the start of a story from a big lorebook). Your relationships still
    // come in, as memories connected to you.
    // Only the parts of the summary about NOW count (where we are, who is here, what is
    // going on). Its "Story so far" names everyone ever met, and in a long story that
    // brought twenty full character sheets on every reply and pushed the events out.
    const scene = [sceneNotes(input.continuity), ...input.history.slice(-SCENE_MESSAGES).map((m) => m.content)].join('\n')
    // Lines share one message, so each costs a little less than a whole message.
    const picked = pickMemories(input.memory, scene, budget, (line) => estimateTokens(line) - 3, input.relevance, user)
    memoriesIncluded = picked.included
    memoriesDropped = picked.dropped
    memoryPicks = [...(threads?.picks ?? []), ...picked.picks]
    memoriesIncluded += threads?.picks.length ?? 0
    memoriesDropped += threads?.dropped ?? 0
    const parts: string[] = []
    if (picked.relevant.length) parts.push(`Relevant right now:\n${picked.relevant.join('\n')}`)
    if (picked.other.length) parts.push(`${picked.relevant.length ? 'Also known' : 'Known'}:\n${picked.other.join('\n')}`)
    if (parts.length) sections.add('Saved memories', `${MEMORY_HEADER}\n${parts.join('\n\n')}`)
    if (threads) sections.add('Story threads', threads.text)
  }

  if (input.continuity?.trim()) sections.add('Story so far', continuitySection(input.continuity))

  const system: ChatMessage = { role: 'system', content: sections.text }
  // If you switched persona during the story, your older messages say who wrote them,
  // in the same (Name) format the narrator uses, so it does not mix the two up.
  const history = joinNarratorTurns(
    input.history.map((m) =>
      m.role === 'user' && m.speaker && m.speaker !== user
        ? { role: m.role, content: `(${m.speaker})\n${m.content}` }
        : m.role === 'assistant' && m.interlude !== undefined
          ? // A "Meanwhile..." scene: the narrator is told you were not there.
            { role: m.role, content: `${interludeNote(user, m.interlude)}\n${m.content}` }
          : { role: m.role, content: m.content }
    )
  )
  return {
    ...fitHistory(system, history, input.contextTokens, input.maxTokens),
    parts: sections.parts(),
    memoriesIncluded,
    memoriesDropped,
    memoryPicks
  }
}

/**
 * Who is in the scene. Local models (Gemma, for one) bring every character from the
 * opening scene along everywhere, even after the user walked away from them. This keeps
 * people where the story left them; the spotlight brings back anyone away too long.
 */
export function sceneCastRule(userName: string): string {
  return (
    `Only characters present in the current scene speak or act. People stay where the story left them: ` +
    `anyone ${userName} leaves behind, or who leaves, is gone until the story brings them back. Nobody tags along unless the story says so. ` +
    `Add no new people unless the scene needs it.`
  )
}

/** At most this many OCs are listed by name on every reply. */
export const MAX_LISTED_ORIGINALS = 40

/**
 * Original characters (OCs) the user made for this world. Small models tend to fall
 * back on the famous canon cast ("the first-years" becomes only the three main
 * characters), so every OC is named on each reply with a short reminder of who they
 * are, and the narrator is told to include them as equals. Their full details still
 * come through the saved memories when they matter.
 */
export function originalsSection(originals: Array<{ name: string; summary: string }>, userName: string): string | null {
  const user = userName.trim().toLowerCase()
  // OCs whose "who they are" line names the player (a familiar: "Small fox
  // spirit, bound to Mira Vale") come with the persona, so they are not listed again.
  const cast = originals
    .filter((o) => o.name.trim() && o.name.trim().toLowerCase() !== user)
    .map((o) => ({ ...o, blurb: originalBlurb(o.summary, o.name) }))
    .filter((o) => !(user.length >= 2 && mentions(o.blurb, [userName])))
  if (cast.length === 0) return null
  const lines = cast.slice(0, MAX_LISTED_ORIGINALS).map((o) => castLine(o.name, o.blurb, pronounsOf(o.summary)))
  if (cast.length > MAX_LISTED_ORIGINALS) lines.push(`- ...and ${cast.length - MAX_LISTED_ORIGINALS} more.`)
  return [
    'These original characters are full members of the cast, exactly as real and important as any famous character. ' +
      'When a scene involves a group they belong to (a class, a team, the staff, "everyone") and they are there, include them alongside the others, ' +
      'and give them their own lines, opinions and moments. Never fall back on only the famous characters. ' +
      'Being listed is no reason to bring someone in. Use the pronouns given.',
    ...lines
  ].join('\n')
}

/**
 * The canon characters from the player's own place, listed the same way as the OCs, so
 * the famous few are one line among many instead of the only names the narrator sees.
 */
export function localCanonSection(people: Array<{ name: string; blurb: string; pronouns?: string }>, userName: string): string | null {
  const user = userName.trim().toLowerCase()
  const list = people.filter((p) => p.name.trim() && p.name.trim().toLowerCase() !== user)
  if (!list.length) return null
  return [
    `Others from the same place as ${userName} (canon characters, no more important than the original characters above). ` +
      'They come into the story only when it calls for them, and when it does, not always the same few:',
    ...list.map((p) => castLine(p.name, p.blurb, p.pronouns ?? ''))
  ].join('\n')
}

/** "- Quinn Merrow (they/them): Second-year..." */
function castLine(name: string, blurb: string, pronouns: string): string {
  const who = pronouns ? `${name} (${pronouns})` : name
  return blurb ? `- ${who}: ${blurb}` : `- ${who}`
}

/**
 * A character's pronouns from their sheet ("Gender: nonbinary (they/them)", "Pronouns: she/her"),
 * or '' if it gives none. Listed with every name so a small model doesn't guess (Gemma
 * called Quinn "he").
 */
export function pronounsOf(summary: string): string {
  const own = summary.match(/^\W*pronouns?\W*:\W*([a-z]+\/[a-z]+(?:\/[a-z]+)?)/im)
  if (own) return own[1].toLowerCase()
  const inGender = summary.match(/^\W*gender\W*:[^\n]*?\b(she\/her|he\/him|they\/them|xe\/xem|she\/they|he\/they)\b/im)
  return inGender ? inGender[1].toLowerCase() : ''
}

/** A section heading in a character sheet ("Basic Information", "Background:") rather than real text. */
function isHeading(line: string): boolean {
  if (/:\s*$/.test(line)) return true
  return !/[.!?,:;]/.test(line) && line.split(/\s+/).length <= 3
}

/** A short "who they are" for the OC list: a Role line if there is one, else the first real sentence. */
export function originalBlurb(summary: string, name: string): string {
  const lines = summary
    .split('\n')
    .map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean)
  const role = lines.find((l) => /^(role|occupation)\s*:/i.test(l))
  let text = role
    ? role.replace(/^[^:]+:\s*/, '')
    : (lines.find(
        (l) =>
          !/^(name|full name|aliases?|age|gender|pronouns?|sexuality|nickname)\s*:/i.test(l) &&
          l.toLowerCase() !== name.toLowerCase() &&
          !isHeading(l)
      ) ?? '')
  // "Species: Grade 2 cursed spirit" reads better without its label.
  text = text.replace(/^[A-Za-z][\w /]{0,24}:\s+(?=\S)/, '')
  text = text.replace(/\s*Original character\.?\s*$/i, '').trim()
  const sentence = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text
  return sentence.length > 140 ? `${sentence.slice(0, 137).trimEnd()}...` : sentence
}

/**
 * Asks the narrator to tag the expression of characters who have expression pictures.
 * The list of allowed words keeps a small model from inventing ones with no picture.
 * Your own character is left out: the narrator never writes for you.
 */
export function expressionSection(characters: Array<{ name: string; labels: string[] }>, userName: string): string | null {
  const user = userName.trim().toLowerCase()
  // Characters with the same set of expressions share one line, so thirteen characters
  // with the usual eleven faces cost one list instead of thirteen.
  const groups: Array<{ names: string[]; labels: string[]; key: string }> = []
  for (const c of characters.filter((c) => c.labels.length && c.name.trim().toLowerCase() !== user).slice(0, 30)) {
    const labels = [...new Set(c.labels)]
    const key = [...labels].sort().join(',')
    const same = groups.find((g) => g.key === key)
    if (same) same.names.push(c.name)
    else groups.push({ names: [c.name], labels, key })
  }
  const lines = groups.map((g) => `- ${g.names.join(', ')}: ${g.labels.join(', ')}`)
  if (!lines.length) return null
  const first = characters.find((c) => c.labels.length && c.name.trim().toLowerCase() !== user)!
  return [
    "Expressions: some characters have pictures for their facial expression. When one of them speaks, add their current expression in square brackets after the label, chosen ONLY from their list:",
    ...lines,
    `Example: (${first.name.split(' ')[0]}) [${first.labels[0]}]`,
    'Do not tag (Narrator) or characters who are not listed.'
  ].join('\n')
}

/**
 * Asks the narrator to tag a change of clothes for characters who have outfit sets,
 * like (Mira) [outfit: pajamas]. Characters in the current scene are listed first,
 * and the list is kept short so it costs little room.
 */
export function outfitSection(characters: Array<{ name: string; outfits: string[] }>, userName: string, recent = ''): string | null {
  const user = userName.trim().toLowerCase()
  const scene = recent.toLowerCase()
  const list = characters
    .filter((c) => c.outfits.length >= 2 && c.name.trim().toLowerCase() !== user)
    .map((c) => ({ c, here: scene.includes(c.name.split(' ')[0].toLowerCase()) }))
    .sort((a, b) => Number(b.here) - Number(a.here))
    .slice(0, 12)
    .map(({ c }) => c)
  if (!list.length) return null
  const first = list[0]
  return [
    "Outfits: these characters have pictures in different outfits. When one of them changes clothes (or first appears in other clothes), add the outfit once after their label, chosen ONLY from their list ('usual' = their normal look):",
    ...list.map((c) => `- ${c.name}: ${c.outfits.join(', ')}`),
    `Example: (${first.name.split(' ')[0]}) [outfit: ${first.outfits.find((o) => o !== 'usual') ?? first.outfits[0]}]`
  ].join('\n')
}

/**
 * How each character feels about the player in this chat. Scores go in words AND
 * numbers: small models follow "distrusts" more reliably than "-5".
 */
export function bondsSection(
  bonds: Array<{ name: string; trust: number; affection: number; respect: number; feeling: string }>,
  userName: string
): string | null {
  const user = userName.trim().toLowerCase()
  const lines = bonds
    .filter((b) => b.name.trim().toLowerCase() !== user)
    .map((b) => {
      const scores = BOND_SCALES.map((s) => `${describeScore(s.key, b[s.key])} them (${s.label.toLowerCase()} ${b[s.key] > 0 ? '+' : ''}${b[s.key]})`)
      return `- ${b.name}: ${scores.join(', ')}.${b.feeling.trim() ? ` In short: ${b.feeling.trim()}.` : ''}`
    })
  if (!lines.length) return null
  return [
    `How characters feel about ${userName} in this story (scores from -10 to +10). Let it show in how they talk to and treat ${userName}; feelings change only through what happens in the story:`,
    ...lines
  ].join('\n')
}

/** The World & lore parts and the headings the narrator sees for them. */
export const WORLD_LORE_PARTS = [
  ['premise', 'Overview'],
  ['setting', 'Setting'],
  ['tone', 'Tone & themes'],
  ['rules', 'Rules & powers'],
  ['lore', 'Key lore & history']
] as const

/**
 * World & lore: what the narrator always knows about this world. Unlike saved
 * memories (which are picked per scene and may be left out when the context is
 * full), this is sent in full on every reply.
 */
export function worldLoreSection(
  universeName: string,
  universeDescription: string,
  narrator: NarratorProfile,
  fill: (t: string) => string = (t) => t
): string | null {
  const parts: string[] = []
  if (universeDescription.trim()) parts.push(`In short:\n${fill(universeDescription.trim())}`)
  for (const [key, heading] of WORLD_LORE_PARTS) {
    const text = (narrator[key] ?? '').trim()
    if (text) parts.push(`${heading}:\n${fill(text)}`)
  }
  if (parts.length === 0) return null
  return `World & lore of "${universeName}" (always true in this story; use it naturally, don't recite it):\n\n${parts.join('\n\n')}`
}

/** How to narrate: the writing style, the genres, then the user's own notes. */
export function narrationStyleSection(narrator: NarratorProfile, fill: (t: string) => string = (t) => t): string | null {
  return narrationStyleText(narrator, fill)
}

const MEMORY_HEADER =
  'What is already established in this world (saved memories; stay consistent with them):'

/** How many recent messages decide what the scene is about. */
const SCENE_MESSAGES = 8

/**
 * Joins narrator messages that follow each other (a reply and then a "Meanwhile..."
 * interlude) into one, because many chat templates (Gemma's among them) refuse two
 * AI turns in a row.
 */
export function joinNarratorTurns<M extends { role: MessageRole; content: string }>(history: M[]): M[] {
  const out: M[] = []
  for (const m of history) {
    const prev = out.at(-1)
    if (prev && prev.role === 'assistant' && m.role === 'assistant') out[out.length - 1] = { ...prev, content: `${prev.content}\n\n${m.content}` }
    else out.push(m)
  }
  return out
}

function toChatMessage(m: { role: MessageRole; content: string }): ChatMessage {
  if (m.role === 'assistant') return { role: 'assistant', content: m.content }
  if (m.role === 'user') return { role: 'user', content: m.content }
  // Narrator and system notes are passed as system messages.
  return { role: 'system', content: m.content }
}

// ------------------------------------------------------------ continue / impersonate

/**
 * Adds a one-off instruction at the end of the prompt, as the user's turn. If the
 * last message already is the user's, the instruction joins it, because many chat
 * templates (Gemma's among them) refuse two user messages in a row.
 */
export function withInstruction(messages: ChatMessage[], instruction: string): ChatMessage[] {
  const out = messages.map((m) => ({ ...m }))
  const last = out.at(-1)
  if (last && last.role === 'user') last.content = `${last.content}\n\n${instruction}`
  else out.push({ role: 'user', content: instruction })
  return out
}

/**
 * The director's note: your steering note for this chat. It goes at the very end of
 * the prompt (with your newest message), where even a small model pays attention,
 * and never into the saved chat.
 */
export function directorNoteText(note: string): string {
  return `[Director's note from the user, out of character. Follow it in your reply without mentioning it: ${note.trim()}]`
}

/** Adds the director's note to a built prompt, and to its parts for Prompt preview. */
export function withDirectorNote<P extends BuiltPrompt>(prompt: P, note: string): P {
  if (!note.trim()) return prompt
  const text = directorNoteText(note)
  return {
    ...prompt,
    messages: withInstruction(prompt.messages, text),
    parts: [...prompt.parts, { label: "Director's note", tokens: Math.ceil((text.length + 2) / 3.5) }]
  }
}

/** True when a reply looks cut off in the middle of a sentence. */
export function looksCutOff(text: string): boolean {
  return !/[.!?…"”’'*)\]~—-]\s*$/.test(text.trim())
}

/** The instruction for Continue: write more of the last reply, without repeating it. */
export function continueInstruction(userName: string, narrated: boolean, cutOff: boolean): string {
  const who = narrated ? 'the Narrator' : 'your character'
  return [
    `[Out of character: do not reply to this note itself. Continue your last reply as ${who}, from exactly where it stopped.`,
    cutOff ? 'It was cut off in the middle: first finish the sentence it stopped in, then go on.' : 'Move the scene forward a little.',
    'Do not repeat or sum up anything you already wrote.',
    narrated ? 'Keep the same (Name) block format.' : '',
    `Do not write ${userName}'s words, actions or decisions, and stop at a moment where ${userName} can respond.]`
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Glues the continuation to the reply. A reply cut off mid-sentence goes on in the
 * same paragraph; otherwise the new text starts a new paragraph. In a narrator chat a
 * new paragraph without a label gets (Narrator), so it is not read as the last
 * speaker's words.
 */
export function joinContinuation(before: string, added: string, narrated: boolean): string {
  const old = before.replace(/\s+$/, '')
  let more = added.replace(/^\s+/, '')
  if (!more) return old
  const startsWithLabel = labelOf(more.split('\n')[0]) !== null
  if (looksCutOff(old) && !startsWithLabel) {
    return /^[,.;:!?…'’)]/.test(more) ? old + more : `${old} ${more}`
  }
  if (narrated && !startsWithLabel && !isNarratorLabel(parseNarration(old).at(-1)?.speaker)) more = `(Narrator)\n${more}`
  return `${old}\n\n${more}`
}

/** The instruction for Impersonate: write the player's next message, not the narrator's. */
export function impersonateInstruction(userName: string, hint: string): string {
  const idea = hint.trim()
  return [
    `[Out of character: for this one message, stop being the narrator and write as ${userName} instead.`,
    `Write ${userName}'s next turn: what ${userName} does, says or thinks next, in the same style and person as ${userName}'s earlier messages.`,
    `Write ONLY ${userName}'s part: no reactions from other characters, no narration of what happens next, no (Name) labels, no notes.`,
    'Keep it to one or two short paragraphs.',
    idea ? `Build it on this idea from the user, keeping its meaning: "${idea}"` : ''
  ]
    .filter(Boolean)
    .join(' ') + ']'
}

/** Tidies an impersonated message: no (Name) label, "Name:" prefix or wrapping notes. */
export function cleanImpersonation(text: string, userName: string): string {
  let out = text.trim()
  const name = userName.trim().toLowerCase()
  const lines = out.split('\n')
  const first = lines[0]?.trim() ?? ''
  const label = /^[([](.+?)[)\]]$/.exec(first) ?? /^\*\*(.+?):?\*\*:?$/.exec(first) ?? /^(.+?):$/.exec(first)
  if (label && label[1].trim().toLowerCase() === name) out = lines.slice(1).join('\n').trim()
  const prefix = new RegExp(`^\\**${escapeRegExp(userName.trim())}(?::\\**|\\**:)\\s*`, 'i')
  out = out.replace(prefix, '')
  return out.trim()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
