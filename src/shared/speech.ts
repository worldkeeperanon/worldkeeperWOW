// Read aloud: turns a story message into plain sentences for a voice to read.
// Labels like "(Mira)" become "Mira:" only when the speaker changes, expression
// tags and markdown are dropped, and the narrator's label is left out.

import { isNarratorLabel } from './narration'

const LABEL = /^\(([^()\n]{1,60})\)\s*(?:\[[^\]\n]{0,40}\])?\s*$/

export interface SpeechPart {
  speaker: string | null
  text: string
}

/** The message split into who says what, cleaned for speaking. */
export function speechParts(content: string, narrated = true): SpeechPart[] {
  const parts: SpeechPart[] = []
  let speaker: string | null = null
  let buffer: string[] = []
  const flush = () => {
    const text = cleanForSpeech(buffer.join(' '))
    if (text) parts.push({ speaker, text })
    buffer = []
  }
  for (const raw of content.split('\n')) {
    const label = narrated ? LABEL.exec(raw.trim()) : null
    if (label) {
      flush()
      speaker = isNarratorLabel(label[1]) ? null : label[1].trim()
      continue
    }
    buffer.push(raw)
  }
  flush()
  return parts
}

/** Removes things a voice would read out awkwardly: markdown, tags, OOC brackets. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/\[[^\]\n]{0,60}\]/g, ' ') // [happy], [Out of character: ...]
    .replace(/[*_~`#>]+/g, '') // markdown
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/\s+/g, ' ')
    .trim()
}

/** One string to read: "Mira says: ..." only when the speaker changes. */
export function speechText(content: string, narrated = true): string {
  let last: string | null = null
  return speechParts(content, narrated)
    .map((p) => {
      const lead = p.speaker && p.speaker !== last ? `${p.speaker}: ` : ''
      last = p.speaker
      return lead + p.text
    })
    .join('\n')
}
