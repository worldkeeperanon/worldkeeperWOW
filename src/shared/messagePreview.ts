import { labelOf } from './narration'

/** The start of a message on one line, without (Name) labels, for lists and quotes. */
export function preview(content: string, max = 200): string {
  const text = content
    .split('\n')
    .filter((line) => labelOf(line) === null)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `…${text.slice(-max).trimStart()}` : text
}
