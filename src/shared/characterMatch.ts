// Finds which character a speaker label in a narrator reply means.
//
// The narrator writes "(Mira)", but the character might be saved as "Mira Vale", or
// have the alias "the Lantern Witch". This picks the character a label points to, so
// the chat can show the right portrait beside their lines.
//
// The rules, tried in order (names are compared ignoring capitals, accents and extra spaces):
//   1. The label is a character's full name or one of their other names (aliases).
//   2. The label is one word that is the first name of exactly one character
//      ("Mira" → "Mira Vale").
//   3. The label contains exactly one character's full name ("Captain Mira Vale").
// If two characters fit equally well, nobody is picked: a missing portrait is better
// than the wrong face.
//
// Path to expressions: the planned expression system will use this same match, then
// pick one of that character's expression pictures (images.kind = 'expression',
// label = "smiling") instead of the portrait.

export interface NamedCharacter {
  name: string
  aliases: string[]
}

/** Lower case, no accents, single spaces, and no leading "the". */
export function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '')
}

function onlyOne<T>(found: T[]): T | null {
  const unique = [...new Set(found)]
  return unique.length === 1 ? unique[0] : null
}

export function matchCharacter<T extends NamedCharacter>(speaker: string | null | undefined, characters: T[]): T | null {
  if (!speaker) return null
  const label = normalizeName(speaker)
  if (!label || label === 'narrator' || label === 'narration') return null
  const namesOf = (c: T) => [c.name, ...c.aliases].map(normalizeName).filter(Boolean)

  // 1. Full name or alias.
  const exact = characters.filter((c) => namesOf(c).includes(label))
  if (exact.length) return onlyOne(exact)

  // 2. A first name on its own.
  if (!label.includes(' ')) {
    const first = characters.filter((c) => namesOf(c).some((n) => n.includes(' ') && n.split(' ')[0] === label))
    if (first.length) return onlyOne(first)
  }

  // 3. A longer label that contains a full name, as whole words.
  const padded = ` ${label} `
  const inside = characters.filter((c) => namesOf(c).some((n) => padded.includes(` ${n} `)))
  return onlyOne(inside)
}
