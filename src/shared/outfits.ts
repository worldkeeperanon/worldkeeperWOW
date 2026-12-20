// Outfits: which set of a character's pictures to show for the current scene.
//
// A picture can be marked with an outfit ("uniform", "casual", "pajamas", or
// anything you type). Pictures with the same outfit form an OUTFIT SET: the plain
// picture plus its expressions. Pictures with no outfit belong to the portrait's
// outfit (the "usual" look).
//
// Which outfit a character is wearing is worked out from the story, in this order:
//   1. You chose one by hand in "Who's here" (it stays until you set it back to Auto).
//   2. The narrator's tag: (Mira) [happy] [outfit: pajamas].
//   3. A guess from the words: "(She tugs at her uniform's collar)" in Mira's own
//      lines, or "Mira changes into her pajamas" in the narration.
//   4. Nothing said yet: the usual look (the portrait's outfit).
// Once a character changes, they keep that outfit until the story says otherwise.
//
// Like expressions, none of this asks the AI anything extra.

import type { ExpressionPicture } from './expressions'
import { pickExpression, withoutSpeech } from './expressions'

export interface OutfitPreset {
  label: string
  /** Words that mean this outfit, used to read tags and to guess from text. */
  words: string[]
}

/** The outfits offered in the pictures window. You can also type your own. */
export const OUTFIT_PRESETS: readonly OutfitPreset[] = [
  { label: 'uniform', words: ['uniform', 'uniforms', 'school uniform', 'blazer', 'sailor uniform', 'gakuran', 'work uniform'] },
  {
    label: 'casual',
    words: ['casual', 'casual clothes', 'everyday clothes', 'street clothes', 'normal clothes', 'regular clothes', 'hoodie', 't-shirt', 'tshirt', 'jeans', 'sweater', 'civvies', 'plain clothes']
  },
  {
    label: 'pajamas',
    words: ['pajamas', 'pyjamas', 'pajama', 'pyjama', 'pjs', 'nightgown', 'nightdress', 'nightclothes', 'sleepwear', 'nightwear', 'nightshirt', 'onesie', 'bathrobe', 'robe']
  },
  { label: 'formal', words: ['formal', 'formal wear', 'formalwear', 'suit', 'tuxedo', 'ball gown', 'gown', 'evening dress', 'cocktail dress', 'dress shirt'] },
  { label: 'swimsuit', words: ['swimsuit', 'swimsuits', 'bikini', 'swimwear', 'swim trunks', 'bathing suit', 'one-piece'] },
  { label: 'yukata', words: ['yukata', 'kimono', 'hakama'] },
  { label: 'winter', words: ['winter clothes', 'winter coat', 'coat', 'parka', 'scarf', 'mittens', 'winter wear'] },
  { label: 'battle', words: ['battle', 'combat', 'armor', 'armour', 'battle gear', 'combat gear', 'combat outfit', 'battle outfit', 'gear'] },
  { label: 'workout', words: ['workout', 'gym clothes', 'tracksuit', 'sportswear', 'training clothes', 'gym uniform', 'jersey'] }
]

/** Lower case, single spaces, no surrounding punctuation. */
export function normalizeOutfit(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[_]+/g, ' ')
    .replace(/[^\p{L}\p{N}' -]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** How an outfit is saved: cleaned up and at most 30 characters. Empty means "the usual look". */
export function cleanOutfitLabel(text: string): string {
  return normalizeOutfit(text).slice(0, 30).trim()
}

function wordsFor(label: string): string[] {
  const l = normalizeOutfit(label)
  const preset = OUTFIT_PRESETS.find((p) => p.label === l)
  return preset ? [l, ...preset.words] : [l].filter(Boolean)
}

/** A tag such as "outfit: pajamas" or "wearing pajamas": returns "pajamas", else null. */
export function outfitTagText(tag: string): string | null {
  const m = /^\s*(?:outfit|wearing|clothes|dressed in|in)\s*[:=-]?\s*(.+)$/i.exec(tag)
  return m ? m[1].trim() || null : null
}

/** Reads a tag ("pajamas", "PJs", "her school uniform") and returns which of `available` it means. */
export function outfitFromTag(tag: string | null | undefined, available: string[]): string | null {
  if (!tag) return null
  const t = normalizeOutfit(tag)
  if (!t) return null
  const exact = available.find((a) => normalizeOutfit(a) === t)
  if (exact) return exact
  const hay = ` ${t} `
  for (const a of available) if (wordsFor(a).some((w) => hay.includes(` ${w} `))) return a
  return null
}

/** Guesses an outfit from words in a line. Only `available` outfits; the first word in the text wins. */
export function guessOutfit(text: string, available: string[]): string | null {
  if (!text.trim() || available.length === 0) return null
  const hay = ` ${normalizeOutfit(text)} `
  let best: { label: string; at: number } | null = null
  for (const a of available) {
    for (const w of wordsFor(a)) {
      const at = hay.indexOf(` ${w} `)
      if (at >= 0 && (!best || at < best.at)) best = { label: a, at }
    }
  }
  return best?.label ?? null
}

/** Narration only counts as a change of clothes with a word like this nearby ("Mira stares at Teo's suit" does not). */
const CHANGE_CUE =
  /\b(wear|wears|wearing|wore|worn|dressed|dresses|dress(?:es)? up|changes?|changed|changing|puts? on|putting on|slips? into|slipped into|pulls? on|pulled on|throws? on|threw on|clad|in (?:her|his|their|my|your|a|an) )/i

export function hasChangeCue(text: string): boolean {
  return CHANGE_CUE.test(text)
}

/** What the app knows about one character's looks. */
export interface OutfitCharacter {
  portraitUrl: string
  /** Pictures tagged with an expression; `outfit` '' = the usual look. */
  expressions?: ExpressionPicture[]
  /** Plain (untagged) pictures that have an outfit: the base picture of that outfit. */
  outfitPictures?: Array<{ outfit: string; url: string }>
  /** The portrait's own outfit ('' = none given). */
  portraitOutfit?: string
}

/** 'usual' (or empty) means the usual look. */
function key(outfit: string | null | undefined): string {
  const o = normalizeOutfit(outfit ?? '')
  return o === 'usual' ? '' : o
}

/** The outfit worn when nothing has been said: the portrait's. '' = the usual look. */
export function usualOutfit(c: OutfitCharacter): string {
  return key(c.portraitOutfit)
}

/** Which outfit a picture belongs to: its own, or (with none given) the usual look. */
function outfitOfPicture(c: OutfitCharacter, outfit: string | null | undefined): string {
  return key(outfit) || usualOutfit(c)
}

/**
 * Every outfit a character has pictures for, the usual look first ('usual' when the
 * portrait has no outfit). Empty if they have only one look.
 */
export function outfitsOf(c: OutfitCharacter): string[] {
  const all = new Set<string>([usualOutfit(c)])
  for (const p of c.outfitPictures ?? []) all.add(outfitOfPicture(c, p.outfit))
  for (const e of c.expressions ?? []) all.add(outfitOfPicture(c, e.outfit))
  if (all.size < 2) return []
  return [...all].map((o) => o || 'usual')
}

/** The character's pictures in one outfit: its plain picture and its expressions. */
export function outfitSet(c: OutfitCharacter, outfit: string | null | undefined): { base: string; expressions: ExpressionPicture[] } {
  const usual = usualOutfit(c)
  const inSet = (want: string) => (c.expressions ?? []).filter((e) => outfitOfPicture(c, e.outfit) === want)
  const want = outfit == null ? usual : key(outfit)
  if (want === usual) return { base: c.portraitUrl, expressions: inSet(usual) }
  const expressions = inSet(want)
  const plain = (c.outfitPictures ?? []).find((p) => key(p.outfit) === want)
  const neutral = expressions.find((e) => normalizeOutfit(e.label) === 'neutral')
  const base = plain?.url ?? neutral?.url ?? expressions[0]?.url
  // An outfit with no pictures (deleted since): stay in the usual look.
  if (!base) return { base: c.portraitUrl, expressions: inSet(usual) }
  return { base, expressions }
}

/** The picture for a moment: the outfit's expression for the tag/text, else the outfit's plain picture. */
export function pictureFor(
  c: OutfitCharacter,
  outfit: string | null | undefined,
  tag: string | null | undefined,
  text: string
): { url: string; expression: string | null } {
  const set = outfitSet(c, outfit)
  const picked = pickExpression(set.expressions, tag, text)
  return picked ? { url: picked.url, expression: picked.label } : { url: set.base, expression: null }
}

/** Reads one speaker's own lines: a tag first, then a guess from their action. */
export function outfitFromLines(c: OutfitCharacter, tag: string | null | undefined, actionText: string): string | null {
  const available = outfitsOf(c)
  if (available.length < 2) return null
  return outfitFromTag(tag, available) ?? guessOutfit(withoutSpeech(actionText), available)
}

/** Reads a narration sentence about this character: only with a change-of-clothes word. */
export function outfitFromNarration(c: OutfitCharacter, sentence: string): string | null {
  const available = outfitsOf(c)
  if (available.length < 2) return null
  const text = withoutSpeech(sentence)
  if (!hasChangeCue(text)) return null
  return guessOutfit(text, available)
}

/** For the narrator: the characters who have more than one outfit, and which. */
export function outfitPromptList(characters: Array<{ name: string } & OutfitCharacter>): Array<{ name: string; outfits: string[] }> {
  return characters.map((c) => ({ name: c.name, outfits: outfitsOf(c) })).filter((c) => c.outfits.length >= 2)
}
