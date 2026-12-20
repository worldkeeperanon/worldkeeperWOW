// Splits a narrator reply into labelled blocks, so the chat can show who is speaking.
//
// The narrator is asked to write like this:
//
//   (Narrator)
//   The rain thickens as the gates close behind you.
//
//   (Mira)
//   (She pulls her hood up)
//   "We should not be out here after dark."
//
// Models do not always follow the format exactly, so a few other label styles are
// accepted too: [Mira], **Mira:**, **Mira**: and Mira: on a line of their own.
//
// The tricky part is telling a LABEL like (Mira) from a short ACTION like (Sighs).
// The rule: a bracketed line straight after a label is an action, and a label must
// look like a name (starts with a capital, at most five words, no commas or full stops).

import { outfitTagText } from './outfits'

export interface NarrationBlock {
  /** Who speaks: "Narrator", a character's name, or null for text before any label. */
  speaker: string | null
  /**
   * The expression the narrator tagged on the label, as written: "angry" for
   * (Mira) [angry]. Null when there is no tag. Which picture it means is decided
   * later (see shared/expressions.ts).
   */
  expression: string | null
  /** The outfit the narrator tagged, as written: "pajamas" for (Mira) [outfit: pajamas]. */
  outfit?: string | null
  lines: NarrationLine[]
}

export interface NarrationLine {
  /** 'action' = a whole line in brackets, like (She pulls her hood up). */
  kind: 'text' | 'action'
  text: string
}

const LABEL_PATTERNS = [
  /^\((.+)\)$/, //        (Name)
  /^\[(.+)\]$/, //        [Name]
  /^\*\*(.+?):\*\*$/, //  **Name:**
  /^\*\*(.+?)\*\*:$/, //  **Name**:
  /^([^\s*()[\]"“”][^*()[\]"“”:]*):$/ // Name:
]

// Small words that can appear inside a name, e.g. "Captain of the Guard", "Ser Alys van Holt".
const NAME_PARTICLES = new Set(['of', 'the', 'de', 'du', 'da', 'del', 'van', 'von', 'der', 'la', 'le', 'al', 'bin', 'no'])

export function looksLikeName(text: string): boolean {
  const name = text.trim()
  if (!name || name.length > 40) return false
  if (/[,.!?;"“”…]/.test(name)) return false
  const words = name.split(/\s+/)
  if (words.length > 5) return false
  if (!/^\p{Lu}/u.test(words[0]) && !/^\p{Lo}/u.test(words[0])) return false
  return words.every((w) => /^[\p{L}\p{M}\p{N}'’\-]+$/u.test(w) && (/^[\p{Lu}\p{Lo}\p{N}]/u.test(w) || NAME_PARTICLES.has(w.toLowerCase())))
}

/** An expression tag: one to three lower-case words, like "angry" or "smiling softly". */
function looksLikeExpression(text: string): boolean {
  const t = text.trim()
  return t.length > 0 && t.length <= 30 && /^[\p{Ll}][\p{Ll}\p{M}'’\- ]*$/u.test(t) && t.split(/\s+/).length <= 3
}

/**
 * Reads a label line, with an optional expression tag. Accepted:
 *   (Mira)   (Mira) [angry]   (Mira, angry)   (Mira: angry)   (Mira - angry)   (Mira | angry)
 * and the other label styles ([Mira], **Mira:**, Mira:) with a [tag] after them.
 */
export function labelParts(line: string): { name: string; expression: string | null; outfit: string | null } | null {
  let trimmed = line.trim()
  let expression: string | null = null
  let outfit: string | null = null
  // Tags after the label: "(Mira) [angry]", "(Mira) {angry}", "(Mira) [angry] [outfit: pajamas]".
  for (let i = 0; i < 2; i++) {
    const tagged = /^(.+?\S)\s*[[{]([^\]}]{1,40})[\]}]$/.exec(trimmed)
    if (!tagged) break
    const before = tagged[1]
    if (!(before.endsWith(')') || before.endsWith(']') || before.endsWith('}') || before.endsWith(':') || before.endsWith('**'))) break
    const asOutfit = outfitTagText(tagged[2])
    if (asOutfit && !outfit) outfit = asOutfit
    else if (looksLikeExpression(tagged[2]) && !expression) expression = tagged[2].trim()
    else break
    trimmed = before
  }
  for (const pattern of LABEL_PATTERNS) {
    const match = pattern.exec(trimmed)
    if (!match) continue
    const inner = match[1].trim()
    if (looksLikeName(inner)) return { name: inner, expression, outfit }
    // A tag inside the brackets: "(Mira, angry)", "(Mira: angry)", "(Mira - angry)", "(Mira | angry)".
    if (pattern === LABEL_PATTERNS[0] || pattern === LABEL_PATTERNS[1]) {
      const split = /^(.+?)\s*(?:,|:|\||\s[-–—]\s)\s*(.+)$/.exec(inner)
      if (split && looksLikeName(split[1]) && looksLikeExpression(split[2]))
        return { name: split[1].trim(), expression: expression ?? split[2].trim(), outfit }
    }
  }
  return null
}

/** Returns the speaker's name if the line is a label, otherwise null. */
export function labelOf(line: string): string | null {
  return labelParts(line)?.name ?? null
}

function isAction(line: string): boolean {
  const t = line.trim()
  return (t.startsWith('(') && t.endsWith(')')) || (t.startsWith('*') && t.endsWith('*') && !t.startsWith('**') && t.length > 2)
}

export function parseNarration(text: string): NarrationBlock[] {
  const blocks: NarrationBlock[] = []
  let current: NarrationBlock = { speaker: null, expression: null, lines: [] }
  let afterLabel = false

  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    const label = afterLabel ? null : labelParts(line)
    if (label) {
      if (current.lines.length || current.speaker !== null) blocks.push(current)
      current = { speaker: label.name, expression: label.expression, outfit: label.outfit, lines: [] }
      afterLabel = true
      continue
    }
    if (line.trim() === '') {
      // Keep blank lines inside a block (paragraphs), but not at its start.
      if (current.lines.length) current.lines.push({ kind: 'text', text: '' })
      continue
    }
    afterLabel = false
    const action = isAction(line) && current.speaker !== null && current.speaker.toLowerCase() !== 'narrator'
    current.lines.push({ kind: action ? 'action' : 'text', text: action ? line.trim().replace(/^[(*]|[)*]$/g, '') : line })
  }
  if (current.lines.length || current.speaker !== null) blocks.push(current)

  // Drop blank lines at the end of each block.
  for (const block of blocks) {
    while (block.lines.length && block.lines.at(-1)!.kind === 'text' && block.lines.at(-1)!.text === '') block.lines.pop()
  }
  return blocks
}

/**
 * True for a label that means the narrator, not a character: (Narrator), (The Narrator),
 * (Narration). The narrator has no face, so it never gets a portrait.
 */
export function isNarratorLabel(speaker: string | null | undefined): boolean {
  if (!speaker) return true
  const s = speaker.trim().toLowerCase().replace(/^the\s+/, '')
  return s === 'narrator' || s === 'narration'
}

/** True when the text uses speaker labels at all (otherwise show it as plain text). */
export function hasLabels(blocks: NarrationBlock[]): boolean {
  return blocks.some((b) => b.speaker !== null)
}
