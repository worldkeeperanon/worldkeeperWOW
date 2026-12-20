// Reply length per chat: Short, Normal or Long. Normal changes nothing. Short and
// Long add a line at the end of the prompt and give the reply less or more room.

export type ReplyLength = 'short' | 'normal' | 'long'
export const REPLY_LENGTHS: readonly ReplyLength[] = ['short', 'normal', 'long']

export const REPLY_LENGTH_LABELS: Record<ReplyLength, string> = { short: 'Short', normal: 'Normal', long: 'Long' }

/** The next length when the button is clicked: Normal → Short → Long → Normal. */
export function nextReplyLength(current: ReplyLength): ReplyLength {
  return current === 'normal' ? 'short' : current === 'short' ? 'long' : 'normal'
}

/** The instruction for the narrator, or null for Normal. */
export function replyLengthInstruction(length: ReplyLength): string | null {
  if (length === 'short') return '[Out of character: keep this reply short, one or two brief paragraphs, then stop at a moment where the user can respond.]'
  if (length === 'long') return '[Out of character: write a longer, richer reply this time, four to six paragraphs with more detail, before stopping at a moment where the user can respond.]'
  return null
}

/** The reply's room in tokens: less for Short, more for Long (never more than half the context). */
export function replyLengthTokens(length: ReplyLength, maxTokens: number, contextTokens: number): number {
  if (length === 'short') return Math.max(96, Math.round(maxTokens * 0.6))
  if (length === 'long') return Math.max(maxTokens, Math.min(Math.round(maxTokens * 1.75), Math.floor(contextTokens / 2)))
  return maxTokens
}
