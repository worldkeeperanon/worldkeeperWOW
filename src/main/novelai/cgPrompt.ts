import { normalizeName } from '@shared/characterMatch'
import type { ConversationView } from '@shared/types'
import type { ChatMessage } from '../chat/promptBuilder'
import { stripThinking } from '../memory/parseFacts'
import { cleanTagAnswer } from './tagAnswer'

// "Ask the AI" in the CG window: your chat AI (e.g. Gemma in KoboldCpp) reads the
// newest messages of the chat and the looks of the characters in the scene, and
// writes two things:
//   DESCRIPTION: what is happening, in plain words (kept in the CG gallery)
//   TAGS:        a NovelAI prompt for the picture
// If you already wrote what is happening yourself, it only writes the tags for it.

export interface CgSceneCharacter {
  name: string
  aliases: string[]
  /** Their World memory description, which usually says how they look. */
  summary: string
}

export interface CgScene {
  /** The newest messages, oldest first, as "Name: text". */
  lines: string[]
  /** Characters named in those messages. */
  characters: Array<{ name: string; summary: string }>
  /** Who you play in this chat. */
  player: { name: string; description: string }
}

/** How many of the newest messages the AI reads. */
export const CG_SCENE_MESSAGES = 8
/** At most this many characters are described to the AI. */
export const CG_SCENE_CHARACTERS = 5
const SCENE_TEXT_MAX = 7000

/**
 * The characters named in the scene text (full name, other name or first name, as
 * whole words), most recently named first. Your own persona is left out: it is
 * described separately.
 */
export function charactersInScene<T extends CgSceneCharacter>(text: string, characters: T[], playerName: string): T[] {
  const haystack = ` ${normalizeName(text).replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ')} `
  const player = normalizeName(playerName)
  const found: Array<{ c: T; at: number }> = []
  for (const c of characters) {
    if (normalizeName(c.name) === player) continue
    const names = [c.name, ...c.aliases].map(normalizeName).filter(Boolean)
    const firstNames = names.filter((n) => n.includes(' ')).map((n) => n.split(' ')[0])
    let at = -1
    for (const n of [...names, ...firstNames]) {
      if (n.length < 2) continue
      at = Math.max(at, haystack.lastIndexOf(` ${n} `))
    }
    if (at >= 0) found.push({ c, at })
  }
  return found.sort((a, b) => b.at - a.at).slice(0, CG_SCENE_CHARACTERS).map((f) => f.c)
}

/** Gathers what the AI needs from a chat: its newest messages and who is in them. */
export function sceneFromChat(chat: ConversationView, characters: CgSceneCharacter[]): CgScene {
  const recent = chat.messages.slice(-CG_SCENE_MESSAGES)
  const lines = recent.map((m) => (m.role === 'user' ? `${m.speakerName || chat.userName}: ${m.content}` : m.content))
  const found = charactersInScene(lines.join('\n'), characters, chat.userName)
  return {
    lines,
    characters: found.map((c) => ({ name: c.name, summary: c.summary })),
    player: { name: chat.userName, description: chat.userPersona }
  }
}

export function buildCgPrompt(scene: CgScene, description: string): ChatMessage[] {
  const typed = description.trim()
  const people = [
    `- ${scene.player.name} (the character the player plays): ${scene.player.description.trim().slice(0, 1200) || 'no description'}`,
    ...scene.characters.map((c) => `- ${c.name}: ${c.summary.trim().slice(0, 1200) || 'no description'}`)
  ].join('\n')
  let story = scene.lines.join('\n\n')
  if (story.length > SCENE_TEXT_MAX) story = '…' + story.slice(story.length - SCENE_TEXT_MAX)
  return [
    {
      role: 'system',
      content: [
        'You help make a CG: one full illustration of a moment in a roleplay story, like the special pictures in a visual novel.',
        'The picture is made by NovelAI, an anime-style image generator that understands Danbooru tags.',
        'Answer in exactly this format, with nothing before or after:',
        'DESCRIPTION: one or two sentences saying what is happening in the picture, in plain words, like a caption in a memory album.',
        'TAGS: one line of comma-separated tags for the picture.',
        '',
        'For the tags: start with how many people are in it (1girl, 1boy, 2girls, 1girl 1boy, ...), then for each person their looks',
        '(hair colour and style, eye colour, clothing, notable features), then what they are doing: poses, actions, expressions,',
        'how they interact, then the place, time of day, weather, lighting and camera angle (e.g. from above, close-up, wide shot).',
        'Only show people who are in this moment. If a character is from a well-known anime, game or book, you may add their canon name and series as tags.',
        'No quality tags, artist names, sentences or explanations in the tag line.'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        `People in the story:\n${people}`,
        `The story so far (newest last):\n${story || '(nothing yet)'}`,
        typed
          ? `Make the CG of this moment: ${typed}\nKeep this as the DESCRIPTION (you may fix spelling), and write the TAGS for it.`
          : 'Make the CG of the newest moment in the story.'
      ].join('\n\n')
    }
  ]
}

/** Reads the AI's answer. Falls back to the best tag line if the labels are missing. */
export function parseCgAnswer(answer: string): { description: string; tags: string } {
  const text = stripThinking(answer).replace(/\*\*/g, '')
  const description = /description\s*:\s*(.+?)(?=\n\s*tags\s*:|$)/is.exec(text)?.[1]?.replace(/\s+/g, ' ').trim() ?? ''
  const tagPart = /tags\s*:\s*([\s\S]+)/i.exec(text)?.[1] ?? text
  return { description: description.replace(/^["']|["']$/g, ''), tags: cleanTagAnswer(tagPart) }
}
