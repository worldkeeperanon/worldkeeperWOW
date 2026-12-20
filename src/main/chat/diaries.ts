import { stripThinking } from '../memory/parseFacts'
import { describeScore } from '@shared/bonds'

/**
 * Character diaries: a character's private journal entry about the story so far.
 * Written from the normal story prompt (so the AI knows the world and the scene),
 * plus this instruction. Never added to the story, never read by the narrator.
 */

export interface DiaryWriter {
  name: string
  summary: string
  /** How they feel about you in this chat, if the bond tracker has anything. */
  bond: { trust: number; affection: number; respect: number; feeling: string } | null
  /** What they believe (character knowledge memories), newest first. */
  knows: string[]
  userName: string
  /** Their last entry in this chat, so a new one does not repeat it. */
  previous: string | null
}

export function diaryInstruction(w: DiaryWriter): string {
  const lines = [
    `[Out of character: do not continue the story. Write ${w.name}'s private diary entry about what has happened recently in this story, as ${w.name} would write it tonight, alone.`,
    `Write in the first person, in ${w.name}'s own voice, vocabulary and way of thinking: their personality should show in how they write, not only in what they write.`,
    `It is private, so ${w.name} is honest here: what they really think and feel, what they worry about or hope for, and things they would never say out loud, especially about ${w.userName}.`,
    `${w.name} only knows what they saw, heard or were told. They do not know about scenes they were not in, or about ${w.userName}'s private thoughts.`
  ]
  if (w.summary.trim()) lines.push(`Who ${w.name} is: ${oneLine(w.summary, 500)}`)
  if (w.bond) {
    const b = w.bond
    const feel = b.feeling.trim() ? ` In their own words: "${oneLine(b.feeling, 200)}".` : ''
    lines.push(
      `How ${w.name} feels about ${w.userName} right now: ${describeScore('trust', b.trust)} them, ${describeScore('affection', b.affection)} them, ${describeScore('respect', b.respect)} them.${feel}`
    )
  }
  if (w.knows.length) lines.push(`Things ${w.name} believes (they may be wrong): ${w.knows.map((k) => oneLine(k, 160)).join('; ')}.`)
  if (w.previous?.trim())
    lines.push(`${w.name}'s last diary entry began: "${oneLine(w.previous, 240)}". Do not repeat it; write about what happened since, or how they see it now.`)
  lines.push(
    `Start with a short heading in ${w.name}'s style (a date, a day, or a few words), then the entry: about 120 to 280 words of plain prose.`,
    'No (Name) labels, no story narration, no notes before or after the entry.]'
  )
  return lines.join(' ')
}

/** Tidies the AI's answer: no thinking, no "(Name)" label, no quotes around the whole entry. */
export function cleanDiary(answer: string, name: string): string {
  let text = stripThinking(answer).trim()
  const label = new RegExp(`^\\s*\\((?:${escape(name)}|narrator|diary)\\)\\s*\\n`, 'i')
  text = text.replace(label, '')
  text = text.replace(/^\s*(?:\*\*)?(?:diary entry|journal entry)(?:\*\*)?\s*:?\s*\n/i, '')
  text = text.replace(/^["“]([\s\S]*)["”]$/, '$1')
  return text.trim()
}

function oneLine(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
