import { describe, expect, it } from 'vitest'
import { matchCharacter, normalizeName } from '../src/shared/characterMatch'

const mira = { name: 'Mira Vale', aliases: ['the Lantern Witch'] }
const mirabel = { name: 'Mirabel', aliases: [] }
const tomas = { name: 'Tomás Reyes', aliases: [] }
const tomasB = { name: 'Tomás Brand', aliases: [] }
const all = [mira, mirabel, tomas]

describe('matching speaker labels to characters', () => {
  it('matches full names and aliases, ignoring capitals, accents and "the"', () => {
    expect(matchCharacter('Mira Vale', all)).toBe(mira)
    expect(matchCharacter('MIRA VALE', all)).toBe(mira)
    expect(matchCharacter('Lantern Witch', all)).toBe(mira)
    expect(matchCharacter('The Lantern Witch', all)).toBe(mira)
    expect(matchCharacter('Tomas Reyes', all)).toBe(tomas)
    expect(normalizeName('  The  Lantern   Witch ')).toBe('lantern witch')
  })

  it('matches a first name on its own, but not part of a word', () => {
    expect(matchCharacter('Mira', all)).toBe(mira)
    expect(matchCharacter('Mirabel', all)).toBe(mirabel)
    expect(matchCharacter('Mir', all)).toBeNull()
  })

  it('matches a longer label that contains a full name', () => {
    expect(matchCharacter('Captain Mira Vale', all)).toBe(mira)
  })

  it('picks nobody when two characters fit, or for the narrator', () => {
    expect(matchCharacter('Tomás', [tomas, tomasB])).toBeNull()
    expect(matchCharacter('Narrator', all)).toBeNull()
    expect(matchCharacter('Stranger', all)).toBeNull()
    expect(matchCharacter(null, all)).toBeNull()
  })

  it('prefers an exact name over a first-name match', () => {
    const mira2 = { name: 'Mira', aliases: [] }
    expect(matchCharacter('Mira', [mira, mira2])).toBe(mira2)
  })
})
