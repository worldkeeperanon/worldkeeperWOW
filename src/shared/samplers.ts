/**
 * Sampler settings: the dials that decide how the AI picks each next word.
 *
 *  - min-p       drops very unlikely words (scaled to how sure the model is). The
 *                best single dial against nonsense when the temperature is high.
 *  - top-p/top-k older ways to drop unlikely words. Off (1 / 0) when min-p is used.
 *  - repetition penalty  makes words that were used recently a little less likely.
 *  - DRY         "Don't Repeat Yourself": stops the model from repeating whole
 *                phrases it already wrote (a common problem in long roleplays).
 *
 * KoboldCpp understands all of them. Other OpenAI-compatible servers get only the
 * standard ones (temperature, top-p), so nothing they don't know is ever sent.
 */

export type SamplerPreset = 'server' | 'balanced' | 'creative' | 'focused' | 'custom'
export const SAMPLER_PRESETS: readonly SamplerPreset[] = ['server', 'balanced', 'creative', 'focused', 'custom']

export interface SamplerSettings {
  preset: SamplerPreset
  minP: number
  topP: number
  topK: number
  repPen: number
  /** How many recent tokens the repetition penalty looks at. */
  repPenRange: number
  /** 0 = DRY off. 0.8 is the usual strength. */
  dryMultiplier: number
}

/** The dials each ready-made preset uses (temperature too, since it works with them). */
export const PRESET_VALUES: Record<Exclude<SamplerPreset, 'server' | 'custom'>, Omit<SamplerSettings, 'preset'> & { temperature: number }> = {
  balanced: { temperature: 1.0, minP: 0.05, topP: 1, topK: 0, repPen: 1.05, repPenRange: 2048, dryMultiplier: 0.8 },
  creative: { temperature: 1.2, minP: 0.08, topP: 1, topK: 0, repPen: 1.05, repPenRange: 2048, dryMultiplier: 0.8 },
  focused: { temperature: 0.7, minP: 0.1, topP: 0.95, topK: 0, repPen: 1.08, repPenRange: 2048, dryMultiplier: 0.8 }
}

export const SAMPLER_PRESET_INFO: Record<SamplerPreset, { name: string; description: string }> = {
  server: { name: 'Server defaults', description: 'Only the temperature is sent; your AI server decides the rest (how it worked before).' },
  balanced: { name: 'Balanced', description: 'Recommended for Gemma and most local models: lively, but stays on track and avoids repeating itself.' },
  creative: { name: 'Creative', description: 'More surprising word choices and ideas. Good for wild scenes; can wander a little.' },
  focused: { name: 'Focused', description: 'Calmer and more predictable. Good for plot-heavy scenes or when the model rambles.' },
  custom: { name: 'Custom', description: 'Set every dial yourself.' }
}

export const DEFAULT_SAMPLERS: SamplerSettings = { preset: 'server', ...withoutTemperature(PRESET_VALUES.balanced) }

function withoutTemperature(v: (typeof PRESET_VALUES)['balanced']): Omit<SamplerSettings, 'preset'> {
  const { temperature: _, ...rest } = v
  return rest
}

/** Allowed range of each dial: [min, max]. */
export const SAMPLER_RANGES: Record<Exclude<keyof SamplerSettings, 'preset'>, [number, number]> = {
  minP: [0, 1],
  topP: [0, 1],
  topK: [0, 200],
  repPen: [1, 1.5],
  repPenRange: [0, 16384],
  dryMultiplier: [0, 3]
}

/** Checks a (partial) sampler update; throws a readable error. */
export function checkSamplers(s: Partial<SamplerSettings>): void {
  if (s.preset !== undefined && !SAMPLER_PRESETS.includes(s.preset)) throw new Error(`Unknown sampler preset "${s.preset}".`)
  for (const [key, [min, max]] of Object.entries(SAMPLER_RANGES)) {
    const value = s[key as keyof typeof SAMPLER_RANGES]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
      throw new Error(`Sampler "${key}" must be between ${min} and ${max}.`)
  }
}

/** The dials in use: a preset's own values, or yours for Custom. */
export function effectiveSamplers(s: SamplerSettings): Omit<SamplerSettings, 'preset'> {
  if (s.preset === 'balanced' || s.preset === 'creative' || s.preset === 'focused') return withoutTemperature(PRESET_VALUES[s.preset])
  const { preset: _, ...rest } = s
  return rest
}

/**
 * The extra fields for the request body. KoboldCpp gets its own names for every
 * dial; other servers only the standard top_p. 'server' sends nothing extra.
 */
export function samplerFields(s: SamplerSettings, server: 'koboldcpp' | 'openai-compatible'): Record<string, unknown> {
  if (s.preset === 'server') return {}
  const v = effectiveSamplers(s)
  if (server !== 'koboldcpp') return v.topP < 1 ? { top_p: v.topP } : {}
  const out: Record<string, unknown> = {
    min_p: v.minP,
    top_p: v.topP,
    top_k: v.topK,
    rep_pen: v.repPen,
    rep_pen_range: v.repPenRange
  }
  if (v.dryMultiplier > 0) {
    out.dry_multiplier = v.dryMultiplier
    out.dry_base = 1.75
    out.dry_allowed_length = 2
    // Where a repeated phrase may "restart": new lines, quotes, and the (Name) labels' brackets.
    out.dry_sequence_breakers = ['\n', ':', '"', '*', '(', ')']
  }
  return out
}

/**
 * Stop sequences that end a reply as soon as the narrator starts writing a block for
 * you, like "(Alex)". Small models sometimes do that despite the instructions.
 */
export function userStopSequences(userName: string): string[] {
  const name = userName.trim()
  if (!name) return []
  return [`\n(${name})`, `\n[${name}]`, `\n${name}:`, `\n**${name}:**`]
}

/**
 * The second half of the guard: if a reply still contains a block for you (for
 * example right at its start, where a stop sequence can't catch it), it is cut
 * there. Returns the text unchanged when there is nothing to cut.
 */
export function cutUserLines(text: string, userName: string): string {
  const name = userName.trim()
  if (!name) return text
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(^|\\n)[ \\t]*(\\(${esc}\\)|\\[${esc}\\]|\\*\\*${esc}:\\*\\*|${esc}:)[ \\t]*(\\[[^\\]\\n]*\\])?[ \\t]*(\\n|$)`, 'i')
  const m = re.exec(text)
  if (!m) return text
  return text.slice(0, m.index).replace(/\s+$/, '')
}

/** Cuts an unfinished last sentence from a reply that ran out of room (keeps at least half). */
export function trimUnfinished(text: string): string {
  const t = text.replace(/\s+$/, '')
  if (/[.!?…"”’*)\]~]$/.test(t)) return t
  const ends = [...t.matchAll(/[.!?…]["”’*)\]]*(?=\s)|["”](?=\s)/g)]
  const last = ends.at(-1)
  if (!last) return t
  const cut = last.index! + last[0].length
  return cut >= t.length * 0.5 ? t.slice(0, cut) : t
}
