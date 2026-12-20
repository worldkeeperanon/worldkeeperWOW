import type { WebLink, WebMood } from './types'

/**
 * The relationship web: who knows, loves or hates who. This file has the parts that
 * need no database or screen: reading the mood of a link from its words, and placing
 * the dots on the page so linked characters sit near each other.
 */

/** True when `text` names `name` as a whole word (any letter case). */
export function mentionsName(text: string, name: string): boolean {
  const n = name.trim()
  if (n.length < 2) return false
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu').test(text)
}

// The first list that matches wins, so "former lover" counts as love and
// "sworn enemy and brother" as enemy (strong feelings go before family).
const MOODS: Array<[WebMood, RegExp]> = [
  ['enemy', /\b(enem(y|ies)|hates?|hatred|hostile|nemesis|arch-?rival|killed|murder\w*|betray\w*|vengeance|revenge|loathes?|despises?|hunts?|wants? (him|her|them) dead|at war)\b/i],
  ['love', /\b(lov(e|es|er|ers|ed|ing)|in love|crush|romanc\w*|married|marriage|husband|wife|spouse|fianc[eé]e?|betrothed|girlfriend|boyfriend|partner in life|dating|sweetheart|beloved|adores?)\b/i],
  ['rival', /\b(rival\w*|competes?|competition|tension|distrust\w*|resents?|resentment|jealous\w*|grudge|uneasy|feud\w*|dislikes?|clash\w*|wary)\b/i],
  ['family', /\b(sister|brother|sibling|twin|mother|father|parent|son|daughter|child|children|cousin|aunt|uncle|niece|nephew|grand\w*|family|clan|kin|adoptive|adopted|step-?\w+|half-?(brother|sister))\b/i],
  ['friend', /\b(friend\w*|best friend|close to|confidant\w*|trusts?|fond of|cares? (for|about)|protects?|protective|classmates?|roommates?|companions?)\b/i],
  ['ally', /\b(all(y|ies|ied)|member of|works? (for|with)|serves?|servant|employ\w*|leader of|leads|led by|teacher|student|mentor|mentee|master|apprentice|pupil|sensei|teammates?|team|partner\w*|colleague\w*|subordinate|boss|captain|commander|agent of|loyal)\b/i]
]

/** The mood of a relationship, from its type and description. */
export function moodOf(relation: string, description = ''): WebMood {
  // The type ("rival of") says more than the details, so it is checked on its own first.
  for (const text of [relation, `${relation} ${description}`]) {
    for (const [mood, pattern] of MOODS) if (pattern.test(text)) return mood
  }
  return 'neutral'
}

/** The mood of a bond with you, from its three scores (-10..+10). */
export function bondMood(b: { trust: number; affection: number; respect: number }): WebMood {
  if (b.affection >= 7) return 'love'
  if (b.affection <= -5 || b.trust <= -6) return 'enemy'
  if (b.affection < 0 || b.trust < -1) return 'rival'
  if (b.affection >= 2 || b.trust >= 3) return 'friend'
  if (b.respect >= 3) return 'ally'
  return 'neutral'
}

export const MOOD_LABELS: Record<WebMood, string> = {
  love: 'Love',
  family: 'Family',
  friend: 'Friends',
  ally: 'Allies & work',
  rival: 'Rivals & tension',
  enemy: 'Enemies',
  neutral: 'Other'
}

export const MOOD_ORDER: WebMood[] = ['love', 'family', 'friend', 'ally', 'rival', 'enemy', 'neutral']

export interface Placed {
  id: string
  x: number
  y: number
}

/**
 * Places the dots: a simple "spring" layout. Every dot pushes the others away, every
 * link pulls its two ends together, and a weak pull keeps everything near the
 * middle. The start positions come from the ids, so the same world always gets the
 * same picture. Returns positions in a box about `size` wide, centred on 0,0.
 */
export function layoutWeb(ids: string[], links: Array<Pick<WebLink, 'from' | 'to'>>, size = 1000, rounds = 320): Placed[] {
  const n = ids.length
  if (n === 0) return []
  if (n === 1) return [{ id: ids[0], x: 0, y: 0 }]
  const index = new Map(ids.map((id, i) => [id, i]))
  const edges = links
    .map((l) => [index.get(l.from), index.get(l.to)] as const)
    .filter((e): e is readonly [number, number] => e[0] !== undefined && e[1] !== undefined && e[0] !== e[1])
  const degree = new Array<number>(n).fill(0)
  for (const [a, b] of edges) {
    degree[a]++
    degree[b]++
  }
  // Start on a spiral, in an order that depends only on the ids.
  const order = ids.map((id, i) => ({ i, h: hash(id) })).sort((a, b) => a.h - b.h)
  const x = new Array<number>(n)
  const y = new Array<number>(n)
  order.forEach(({ i }, k) => {
    const angle = k * 2.399963 // the golden angle spreads points evenly
    const r = (size / 2) * Math.sqrt((k + 0.5) / n)
    x[i] = Math.cos(angle) * r
    y[i] = Math.sin(angle) * r
  })
  const ideal = (size / Math.sqrt(n)) * 0.9
  let heat = size / 10
  const dx = new Array<number>(n)
  const dy = new Array<number>(n)
  for (let round = 0; round < rounds; round++) {
    dx.fill(0)
    dy.fill(0)
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let ddx = x[i] - x[j]
        let ddy = y[i] - y[j]
        let d2 = ddx * ddx + ddy * ddy
        if (d2 < 0.01) {
          ddx = ((i * 7 + j * 13) % 10) / 10 - 0.45
          ddy = ((i * 11 + j * 3) % 10) / 10 - 0.45
          d2 = ddx * ddx + ddy * ddy
        }
        const d = Math.sqrt(d2)
        const push = (ideal * ideal) / d
        dx[i] += (ddx / d) * push
        dy[i] += (ddy / d) * push
        dx[j] -= (ddx / d) * push
        dy[j] -= (ddy / d) * push
      }
    }
    for (const [a, b] of edges) {
      const ddx = x[a] - x[b]
      const ddy = y[a] - y[b]
      const d = Math.max(0.1, Math.sqrt(ddx * ddx + ddy * ddy))
      const pull = (d * d) / ideal
      dx[a] -= (ddx / d) * pull
      dy[a] -= (ddy / d) * pull
      dx[b] += (ddx / d) * pull
      dy[b] += (ddy / d) * pull
    }
    for (let i = 0; i < n; i++) {
      // Gravity: dots without links drift to a ring around the middle instead of flying off.
      const g = degree[i] ? 0.06 : 0.12
      dx[i] -= x[i] * g * (ideal / size) * 4
      dy[i] -= y[i] * g * (ideal / size) * 4
      const len = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i])
      if (len > 0) {
        const step = Math.min(len, heat)
        x[i] += (dx[i] / len) * step
        y[i] += (dy[i] / len) * step
      }
    }
    heat = Math.max(1, heat * 0.985)
  }
  return ids.map((id, i) => ({ id, x: round2(x[i]), y: round2(y[i]) }))
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}
