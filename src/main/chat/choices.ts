import { stripThinking } from '../memory/parseFacts'

/**
 * VN choices ("What could I do?"): the AI suggests a few things you could do or say
 * next, shown as visual-novel choice buttons. Nothing is saved: picking one only puts
 * it in your message box (or sends it, if you hold Shift).
 */

/** The out-of-character instruction added at the end of the story prompt. */
export function choicesInstruction(userName: string, count = 4): string {
  return [
    `[Out of character: do not continue the story. Instead, suggest ${count} different things ${userName} could do or say next, from ${userName}'s point of view.`,
    'Make them clearly different from each other: for example one bold, one careful, one kind or funny, one surprising. Fit the scene and the characters.',
    `Write each as ${userName}'s own short message (one sentence, under 25 words), in the same person and style as ${userName}'s earlier messages. Actions may go in *asterisks*, speech in "quotes".`,
    `Answer ONLY with a numbered list, one per line, like:\n1. ...\n2. ...]`
  ].join(' ')
}

/** Reads the numbered (or bulleted) list from the AI's answer. Returns at most `max` choices. */
export function parseChoices(answer: string, userName: string, max = 4): string[] {
  const text = stripThinking(answer)
  const name = userName.trim().toLowerCase()
  const out: string[] = []
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:\d{1,2}[.):]|[-*•])\s+(.+)$/.exec(raw)
    if (!m) continue
    let choice = m[1].trim()
    // "**Bold:** text" or "Bold – text" headings some models add: keep the text.
    choice = choice.replace(/^\*\*[^*]{1,30}:\*\*\s*|^\*\*[^*]{1,30}\*\*\s*[:–—-]\s*/, '').replace(/^\(([^)]{1,30})\)\s*[:–—-]?\s*/, (all, label: string) => (label.trim().toLowerCase() === name ? '' : all))
    choice = choice.replace(new RegExp(`^${escape(userName.trim())}\\s*:\\s*`, 'i'), '').trim()
    if (choice.length < 2 || choice.length > 300) continue
    if (!out.some((c) => c.toLowerCase() === choice.toLowerCase())) out.push(choice)
    if (out.length >= max) break
  }
  return out
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
