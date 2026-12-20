import { stripThinking } from '../memory/parseFacts'

/** Keeps the tag line from the AI's answer: no thinking, labels, quotes or extra lines. */
export function cleanTagAnswer(answer: string): string {
  const lines = stripThinking(answer)
    .split('\n')
    .map((l) => l.trim().replace(/^[-*>`"']+|[`"']+$/g, '').replace(/^(tags|prompt)\s*:\s*/i, '').trim())
    .filter((l) => l.includes(','))
  const line = lines.sort((a, b) => b.split(',').length - a.split(',').length)[0] ?? ''
  return line
    .split(',')
    .map((t) => t.trim().replace(/\.$/, ''))
    .filter((t) => t && t.length <= 60)
    .join(', ')
}
