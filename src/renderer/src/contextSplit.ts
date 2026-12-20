import type { ContextStatus } from '@shared/types'
/** "World, rules and characters ≈ 4,600 · memories for this scene ≈ 3,600 · story ≈ 300." for the meter's tooltip. */
export function contextSplit(ctx: ContextStatus): string {
  if (ctx.memoryTokens === undefined || ctx.storyTokens === undefined) return ''
  const setup = Math.max(0, ctx.usedTokens - ctx.memoryTokens - ctx.storyTokens)
  return ` World, rules and characters ≈ ${setup.toLocaleString()} · memories for this scene ≈ ${ctx.memoryTokens.toLocaleString()} · story ≈ ${ctx.storyTokens.toLocaleString()}.`
}
