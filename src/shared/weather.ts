// Weather and mood effects for visual novel mode. The effect follows the story:
// the newest message that mentions weather decides it, and it stays until the
// story mentions something else (or says the rain stopped). You can also pin one.

export type WeatherKind = 'none' | 'rain' | 'snow' | 'petals' | 'embers' | 'fog'
export const WEATHER_KINDS: readonly WeatherKind[] = ['none', 'rain', 'snow', 'petals', 'embers', 'fog']
/** 'auto' follows the story; anything else is pinned. */
export type WeatherChoice = 'auto' | WeatherKind

export const WEATHER_LABELS: Record<WeatherKind, string> = {
  none: 'Clear',
  rain: 'Rain',
  snow: 'Snow',
  petals: 'Petals',
  embers: 'Embers',
  fog: 'Fog'
}

// Checked in this order inside one message: an ending beats a start
// ("the rain stopped" means clear), and the more specific kinds come first.
const RULES: Array<{ kind: WeatherKind; pattern: RegExp }> = [
  {
    kind: 'none',
    pattern:
      /\b(?:rain|snow|storm|downpour|drizzle|fog|mist|blizzard)\s+(?:has\s+|had\s+)?(?:(?:finally|slowly|at last|gradually|soon)\s+)?(?:stop(?:s|ped)?|end(?:s|ed)?|ease[sd]?|let up|lets up|cleared|clears|lift(?:s|ed)?|thinn(?:ed|s))\b|\bclear (?:skies|sky|night|morning|day)\b|\bthe (?:sun|moon) (?:breaks|broke|comes|came) (?:out|through)\b/i
  },
  { kind: 'snow', pattern: /\b(?:snow(?:s|ing|fall|flakes?|storm|y)?|blizzard|sleet|flurr(?:y|ies))\b/i },
  { kind: 'petals', pattern: /\b(?:cherry blossoms?|sakura|petals?|blossoms? (?:drift|fall|swirl))/i },
  { kind: 'embers', pattern: /\b(?:embers?|ash(?:es)? (?:drift|fall|rain)|sparks? (?:drift|fly|flew|rise)|inferno|blaze|burning (?:building|city|street|house|ruins))/i },
  { kind: 'rain', pattern: /\b(?:rain(?:s|ing|ed|drops?|fall|water|storm|y)?|drizzl(?:e|ing)|downpour|thunderstorm|pouring)\b/i },
  { kind: 'fog', pattern: /\b(?:fog(?:gy)?|mist(?:y)?|haze|hazy)\b/i }
]

/** The weather one piece of text points to, or null when it says nothing about it. */
export function weatherIn(text: string): WeatherKind | null {
  for (const rule of RULES) if (rule.pattern.test(text)) return rule.kind
  return null
}

/**
 * The weather at the end of these messages (oldest first): the newest message
 * that mentions weather wins. Only the narrator's and characters' words count,
 * not yours, and only the last `lookBack` messages.
 */
export function storyWeather(messages: Array<{ role: string; content: string }>, lookBack = 12): WeatherKind {
  const recent = messages.slice(-lookBack)
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i].role === 'user') continue
    const kind = weatherIn(recent[i].content)
    if (kind) return kind
  }
  return 'none'
}

export function isWeatherChoice(value: unknown): value is WeatherChoice {
  return value === 'auto' || WEATHER_KINDS.includes(value as WeatherKind)
}
