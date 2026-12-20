import { stripThinking } from '../memory/parseFacts'

/**
 * "Meanwhile..." interludes: a short scene somewhere else, at the same time, that the
 * player is not part of. Villains plotting, a friend worrying, a rumour spreading.
 *
 * An interlude is saved as a normal narrator message (so it can be edited, rerolled
 * and deleted like any reply), marked with generation_meta.interlude. When the story
 * is sent to the AI later, the interlude carries a note saying the player was not
 * there, so the narrator does not let your character know what happened in it.
 */

/** The out-of-character instruction added at the end of the story prompt. */
export function interludeInstruction(userName: string, focus: string): string {
  const about = focus.trim()
    ? `It is about: ${focus.trim()}.`
    : [
        `Choose what it is about yourself. Pick something that makes the story richer: for example rivals or villains plotting,`,
        `a friend or ally worrying about ${userName}, someone reacting to what ${userName} did recently, or a quiet moment that hints at trouble to come.`,
        `Use characters who are NOT in ${userName}'s current scene.`
      ].join(' ')
  return [
    `[Out of character: pause ${userName}'s scene. Write a short "Meanwhile..." interlude: a scene happening somewhere else at about the same time, which ${userName} is not part of and does not see.`,
    about,
    `${userName} must not appear in it, speak or act in it.`,
    'Start with ONE line naming where and when, like: Meanwhile: The old shrine, that same night',
    'Then write the scene in your usual format, with (Narrator) and (Name) labels. Keep it to about 120 to 300 words.',
    `Stay true to the world and to what each character knows. End on a small hook or a telling moment; do not go back to ${userName}'s scene.]`
  ].join(' ')
}

/** The note in front of an interlude when the story is sent to the AI later. */
export function interludeNote(userName: string, title: string): string {
  const where = title.trim() ? ` (${title.trim()})` : ''
  return `[Meanwhile, elsewhere${where}: a scene ${userName} was not part of. ${userName} did not see it and does not know what happened in it, unless they learn it later in the story. The story then goes back to ${userName}.]`
}

const TITLE_LINE = /^\s*(?:\*\*|\*|#+\s*)?\s*meanwhile\b[\s.…,:—–-]*([^\n]*)$/i

/**
 * Splits the AI's answer into the "where and when" title and the scene. Works on a
 * half-written answer too (while it streams): an unfinished title line is hidden.
 */
export function parseInterlude(answer: string, final = true): { title: string; content: string } {
  let text = stripThinking(answer).replace(/^\s+/, '')
  const newline = text.indexOf('\n')
  const firstLine = newline === -1 ? text : text.slice(0, newline)
  const m = TITLE_LINE.exec(firstLine)
  if (m) {
    // Still streaming the first line: wait for the whole title before showing anything.
    if (newline === -1 && !final) return { title: '', content: '' }
    const title = m[1]
      .replace(/\*+|_+/g, '')
      .replace(/^[\s.…,:—–-]+|[\s.…:—–-]+$/g, '')
      .trim()
    // "Meanwhile, Mira paced the hall..." is a sentence, not a title: keep it in the scene.
    if (title.length <= 90 && !/[.!?]["”']?$/.test(m[1].trim())) {
      text = newline === -1 ? '' : text.slice(newline + 1)
      return { title, content: tidy(text) }
    }
  } else if (!final && newline === -1 && /^\s*(?:\*\*|\*|#+\s*)?\s*m(e(a(n(w(h(i(le?)?)?)?)?)?)?)?$/i.test(firstLine)) {
    return { title: '', content: '' }
  }
  return { title: '', content: tidy(text) }
}

function tidy(text: string): string {
  return text.replace(/^\s*\n/, '').trimEnd()
}
