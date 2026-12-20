// Bonds: how a character feels about you (the character you play) in one chat.
// Shared by the main process (saving, the narrator's prompt) and the screens.

export type BondScale = 'trust' | 'affection' | 'respect'

export const BOND_SCALES: Array<{ key: BondScale; label: string; low: string; high: string }> = [
  { key: 'trust', label: 'Trust', low: 'suspicious', high: 'trusting' },
  { key: 'affection', label: 'Affection', low: 'hostile', high: 'fond' },
  { key: 'respect', label: 'Respect', low: 'contempt', high: 'admiring' }
]

/** Scores run from -10 to +10. 0 is neutral (or "we just met"). */
export const BOND_MIN = -10
export const BOND_MAX = 10
/** The most one change may move a score. Big moments still feel big; one line can't flip a bond. */
export const BOND_STEP_MAX = 5

export function clampScore(n: number): number {
  return Math.max(BOND_MIN, Math.min(BOND_MAX, Math.round(n)))
}

/**
 * Reads a change typed by you or the AI: "+2", "-1", "2", "−3" (a real minus sign),
 * "+2 (she was touched)". Empty or unreadable = no change (0). Kept within ±5.
 */
export function parseChange(text: string | number | undefined | null): number {
  if (typeof text === 'number') return Number.isFinite(text) ? clampStep(text) : 0
  const m = String(text ?? '')
    .replace(/[−–—]/g, '-')
    .match(/^\s*([+-]?)\s*(\d+(?:\.\d+)?)/)
  if (!m) return 0
  return clampStep((m[1] === '-' ? -1 : 1) * Number(m[2]))
}

function clampStep(n: number): number {
  return Math.max(-BOND_STEP_MAX, Math.min(BOND_STEP_MAX, Math.round(n)))
}

/** A change as text: "+2", "-1", or "" for none. */
export function formatChange(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? String(n) : ''
}

/** A score in words, for the narrator and for tooltips. */
export function describeScore(scale: BondScale, n: number): string {
  const words: Record<BondScale, [string, string, string, string, string, string, string]> = {
    // very low, low, slightly low, neutral, slightly high, high, very high
    trust: ['deeply distrusts', 'distrusts', 'is wary of', 'is unsure about', 'somewhat trusts', 'trusts', 'completely trusts'],
    affection: ['hates', 'dislikes', 'is cold towards', 'feels neutral about', 'likes', 'is fond of', 'loves'],
    respect: ['despises', 'looks down on', 'is unimpressed by', 'has no strong view of', 'respects', 'greatly respects', 'deeply admires']
  }
  const w = words[scale]
  const i = n <= -8 ? 0 : n <= -4 ? 1 : n <= -1 ? 2 : n === 0 ? 3 : n <= 3 ? 4 : n <= 7 ? 5 : 6
  return w[i]
}

/** The three changes of a suggestion or edit, read from its fields. */
export function changesOf(fields: Record<string, string | undefined>): Record<BondScale, number> {
  return {
    trust: parseChange(fields.trust),
    affection: parseChange(fields.affection),
    respect: parseChange(fields.respect)
  }
}

/** "Trust +2, Respect -1" (or "no score change"). */
export function describeChanges(c: Record<BondScale, number>): string {
  const parts = BOND_SCALES.filter((s) => c[s.key] !== 0).map((s) => `${s.label} ${formatChange(c[s.key])}`)
  return parts.length ? parts.join(', ') : 'no score change'
}
