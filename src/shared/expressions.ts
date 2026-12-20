// Expressions: which of a character's pictures to show for the current moment.
//
// A character can have pictures tagged with an expression ("happy", "angry", or
// anything you type, like "battle-ready"). When the story shows them, the app
// picks the picture that fits, in this order:
//
//   1. The narrator's tag. The narrator is asked to write (Mira) [angry] for
//      characters who have expression pictures. A tag that names one of the
//      character's expressions, or a word that means the same ("furious" → angry),
//      picks that picture.
//   2. A guess from the words. "(She grins)" means happy, "scowling" means angry.
//      Only expressions the character has a picture for can be guessed.
//   3. Nothing fits: the portrait is shown.
//
// None of this asks the AI anything extra, so it works the same with a small
// local model as with a big one.

export interface ExpressionPreset {
  /** The label saved on the picture. */
  label: string
  /** Words that mean this expression, used to read tags and to guess from text. */
  words: string[]
}

/** The expressions offered in the pictures window. You can also type your own. */
export const EXPRESSION_PRESETS: readonly ExpressionPreset[] = [
  { label: 'neutral', words: ['neutral', 'calm', 'default', 'normal', 'blank', 'impassive', 'expressionless', 'composed', 'serene'] },
  {
    label: 'happy',
    words: ['happy', 'smile', 'smiles', 'smiling', 'smiled', 'grin', 'grins', 'grinning', 'grinned', 'beam', 'beams', 'beaming', 'cheerful', 'joyful', 'glad', 'delighted', 'pleased', 'excited', 'joy']
  },
  { label: 'laughing', words: ['laughing', 'laugh', 'laughs', 'laughed', 'giggle', 'giggles', 'giggling', 'chuckle', 'chuckles', 'chuckling', 'cackle', 'cackles'] },
  {
    label: 'sad',
    words: ['sad', 'sadly', 'unhappy', 'sorrow', 'sorrowful', 'gloomy', 'downcast', 'frown', 'frowns', 'frowning', 'sigh', 'sighs', 'sighing', 'melancholy', 'mournful', 'dejected', 'hurt', 'disappointed', 'heartbroken', 'grief']
  },
  { label: 'crying', words: ['crying', 'cry', 'cries', 'cried', 'tears', 'tearful', 'weep', 'weeps', 'weeping', 'sob', 'sobs', 'sobbing'] },
  {
    label: 'angry',
    words: ['angry', 'angrily', 'anger', 'mad', 'furious', 'rage', 'enraged', 'scowl', 'scowls', 'scowling', 'glare', 'glares', 'glaring', 'snarl', 'snarls', 'snarling', 'growl', 'growls', 'irritated', 'annoyed', 'livid', 'seething', 'fuming', 'hostile']
  },
  {
    label: 'surprised',
    words: ['surprised', 'surprise', 'shocked', 'shock', 'startled', 'astonished', 'amazed', 'gasp', 'gasps', 'gasping', 'stunned', 'wide-eyed', 'blinks']
  },
  {
    label: 'scared',
    words: ['scared', 'afraid', 'fear', 'fearful', 'frightened', 'terrified', 'nervous', 'anxious', 'worried', 'panicked', 'panic', 'trembling', 'trembles', 'shaking', 'flinch', 'flinches', 'uneasy']
  },
  {
    label: 'embarrassed',
    words: ['embarrassed', 'blush', 'blushes', 'blushing', 'flustered', 'sheepish', 'shy', 'bashful', 'awkward', 'ashamed', 'flushed']
  },
  { label: 'thinking', words: ['thinking', 'thoughtful', 'pensive', 'ponder', 'ponders', 'pondering', 'considering', 'curious', 'puzzled', 'confused', 'musing', 'hums'] },
  { label: 'smug', words: ['smug', 'smugly', 'smirk', 'smirks', 'smirking', 'smirked', 'cocky', 'teasing', 'sly', 'mischievous', 'confident', 'proud'] }
]

/** Lower case, single spaces, no surrounding punctuation. */
export function normalizeExpression(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[_]+/g, ' ')
    .replace(/[^\p{L}\p{N}' -]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** How a label is saved: cleaned up and at most 30 characters. Empty means "no expression". */
export function cleanExpressionLabel(text: string): string {
  return normalizeExpression(text).slice(0, 30).trim()
}

function presetFor(label: string): ExpressionPreset | undefined {
  const l = normalizeExpression(label)
  return EXPRESSION_PRESETS.find((p) => p.label === l)
}

/** The words that count for a label: a preset's word list, or the label's own words. */
function wordsFor(label: string): string[] {
  const preset = presetFor(label)
  return preset ? preset.words : [normalizeExpression(label)].filter(Boolean)
}

/**
 * Reads a narrator tag ("angry", "Furious", "smiling softly") and returns which of
 * `available` it means, or null. Exact labels win; then a label whose word list holds
 * any word of the tag.
 */
export function expressionFromTag(tag: string | null | undefined, available: string[]): string | null {
  if (!tag) return null
  const t = normalizeExpression(tag)
  if (!t) return null
  const exact = available.find((a) => normalizeExpression(a) === t)
  if (exact) return exact
  const tagWords = t.split(' ')
  for (const a of available) {
    const words = wordsFor(a)
    if (words.includes(t) || tagWords.some((w) => words.includes(w))) return a
  }
  // A tag that is a known preset word for another preset: map through it ("grinning" → happy).
  const preset = EXPRESSION_PRESETS.find((p) => p.words.includes(t) || tagWords.some((w) => p.words.includes(w)))
  if (preset) {
    const match = available.find((a) => normalizeExpression(a) === preset.label)
    if (match) return match
  }
  return null
}

/**
 * Guesses an expression from words in a line ("She grins at you" → happy). Only labels
 * in `available` can be returned. The word that comes first in the text wins.
 */
export function guessExpression(text: string, available: string[]): string | null {
  if (!text.trim() || available.length === 0) return null
  const haystack = ` ${normalizeExpression(text)} `
  let best: { label: string; at: number } | null = null
  for (const a of available) {
    for (const word of wordsFor(a)) {
      const at = haystack.indexOf(` ${word} `)
      if (at >= 0 && (!best || at < best.at)) best = { label: a, at }
    }
  }
  return best?.label ?? null
}

/**
 * The part of a line that describes what someone DOES, not what they say: quoted
 * speech is dropped, so "I'm not afraid of you" does not read as scared.
 */
export function withoutSpeech(text: string): string {
  return text.replace(/"[^"\n]*"|“[^”\n]*”/g, ' ')
}

export interface ExpressionPicture {
  label: string
  url: string
  /** The outfit set this picture belongs to (see outfits.ts). Missing or '' = the usual look. */
  outfit?: string
}

/**
 * Picks the picture for a moment: the narrator's tag, else a guess from `text`,
 * else null (show the portrait). Returns the picture and its label.
 */
export function pickExpression(
  expressions: ExpressionPicture[],
  tag: string | null | undefined,
  text: string
): ExpressionPicture | null {
  if (expressions.length === 0) return null
  const labels = [...new Set(expressions.map((e) => e.label))]
  const label = expressionFromTag(tag, labels) ?? guessExpression(text, labels)
  return label ? (expressions.find((e) => e.label === label) ?? null) : null
}
