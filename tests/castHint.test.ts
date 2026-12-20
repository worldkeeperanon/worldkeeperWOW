import { describe, expect, it } from 'vitest'
import { localCanonSection } from '../src/main/chat/promptBuilder'
import { castHint, capitalised, localCast, mentionedGroup } from '../src/main/chat/castHint'

const cast = [
  { name: 'Tobin Marsh', summary: 'Role: Protagonist; first-year at Tokyo Thornfield High.' },
  { name: 'Rosalind Penn', summary: 'Role: first-year at Tokyo Thornfield High.' },
  { name: 'Wren Holloway', summary: 'Role: first-year at Tokyo Thornfield High.' },
  { name: 'Kestrel Ashdown', summary: 'Role: Second-year at Tokyo Thornfield High.' },
  { name: 'Bramble', summary: 'Role: Semi-grade 2 second-year at Tokyo Thornfield High.' },
  { name: 'Nell Brightwater', summary: 'Role: First-year student sorcerer at Tokyo Thornfield High.' },
  { name: 'Linnet Ashdown', summary: 'Role: Second-year student at Kyoto Thornfield High.' },
  { name: 'Imogen Faye', summary: 'Role: Doctor at Tokyo Thornfield High.' },
  { name: 'Mochi', summary: 'Species: Grade 4 cursed spirit, joined to Liesel Hartwell.' }
]
const liesel = { name: 'Liesel Hartwell', persona: 'Role: First-year student sorcerer at Tokyo Thornfield High.' }
const names = (note: string | null) =>
  (note?.match(/(?:suggests\)|one of these): (.*?)(?:\. Don't|, rather than)/)?.[1] ?? '')
    .split('; ')
    .filter(Boolean)
    .map((p) => p.replace(/ \(.*\)$/, ''))
/** A repeatable "random" for tests. */
const seq = (seed: number) => () => ((seed = (seed * 9301 + 49297) % 233280) / 233280)

describe('the cast hint', () => {
  it('asks for a surprise when your message brings in people, and otherwise only steers new arrivals', () => {
    expect(castHint('Liesel sits down.', cast, liesel, [])).toMatch(/^Bring in nobody new this reply unless Liesel Hartwell's message brings someone in/)
    expect(castHint('Someone knocks.', cast, liesel, [])).toMatch(/Make it a surprise/)
    expect(mentionedGroup('She hears a couple of other students.')).not.toBeNull()
    expect(mentionedGroup('Someone knocks.')).not.toBeNull()
  })

  it('suggests students from your own school, never your companions, and not always the same three', () => {
    const seen = new Set<string>()
    for (let i = 1; i <= 30; i++) for (const n of names(castHint('She hears other students down the corridor.', cast, liesel, [], seq(i)))) seen.add(n)
    expect(seen.has('Kestrel Ashdown')).toBe(true)
    expect(seen.has('Nell Brightwater')).toBe(true)
    expect(seen.has('Linnet Ashdown')).toBe(false) // Kyoto
    expect(seen.has('Imogen Faye')).toBe(false) // not a student
    expect(seen.has('Mochi')).toBe(false) // comes with Liesel
  })

  it('treats "someone" in the dorms as a student', () => {
    const seen = new Set<string>()
    for (let i = 1; i <= 30; i++) for (const n of names(castHint('She hears someone in the next room.', cast, liesel, ['They reach the dorms.'], seq(i)))) seen.add(n)
    expect(seen.has('Imogen Faye')).toBe(false)
    expect(seen.size).toBeGreaterThan(3)
  })

  it('leaves out anyone the message already names', () => {
    for (let i = 1; i <= 10; i++) expect(names(castHint('Kestrel and some students walk in.', cast, liesel, [], seq(i)))).not.toContain('Kestrel Ashdown')
  })

  it('reads place names from your own line', () => {
    expect(capitalised('First-year student sorcerer at Tokyo Thornfield High.')).toEqual(['Tokyo', 'Thornfield', 'High'])
  })

  it('never names anyone to keep away, and leaves whoever is here alone', () => {
    const story = ['Tobin waves.', 'Tobin and Rosalind laugh.', 'Tobin Marsh runs off with Rosalind.', 'Rosalind sighs.', ...Array(8).fill('Liesel hums.')]
    const note = castHint('Liesel sits down.', cast, liesel, story)!
    expect(note).toContain('Everyone already in the scene stays')
    expect(note).not.toMatch(/plenty of scenes|away|leave/i)
  })

  it('names nobody in the standing note, so it never reads as an invitation', () => {
    for (let i = 1; i <= 10; i++) expect(names(castHint('Liesel walks in and bows. "Erm hello..." She says softly.', cast, liesel, [], seq(i)))).toEqual([])
    const note = castHint('Liesel walks in and bows.', cast, liesel, [])!
    for (const c of cast) expect(note).not.toContain(c.name.split(' ')[0])
  })

  it('lists the canon people from your own place, alphabetically, without OCs, your companions or other schools', () => {
    const withOc = [...cast.map((c) => ({ ...c, isOriginal: c.name === 'Nell Brightwater' }))]
    expect(localCast(withOc, liesel).map((p) => p.name)).toEqual([
      'Bramble', 'Imogen Faye', 'Kestrel Ashdown', 'Rosalind Penn', 'Tobin Marsh', 'Wren Holloway'
    ])
    expect(localCast(withOc, { name: 'Wanderer', persona: 'A quiet traveller.' })).toEqual([])
  })
})

describe('the rest of the cast in the prompt', () => {
  it('lists canon people from your place like the OCs, never you', () => {
    const text = localCanonSection([{ name: 'Pip Hoshi', blurb: 'Third-year at Tokyo Thornfield High.' }, { name: 'Liesel Hartwell', blurb: 'x' }], 'Liesel Hartwell')!
    expect(text).toContain('- Pip Hoshi: Third-year at Tokyo Thornfield High.')
    expect(text).not.toContain('- Liesel')
    expect(localCanonSection([], 'Liesel Hartwell')).toBeNull()
  })
})

describe('your own character moving', () => {
  it('never counts as someone arriving', () => {
    for (const m of ['Liesel walks in and bows "Erm hello..." She says in the softest, most feminine voice she can.', 'Liesel steps into the office.', 'She enters the room and sits down.'])
      expect(mentionedGroup(m), m).toBeNull()
  })
})

describe('ways of bringing in someone unnamed', () => {
  it('reads natural wording, not only knocks', () => {
    for (const m of ['A student enters the room.', 'Someone dives in from above!', 'A tall girl walks in.', 'Two strangers appear at the gate.', 'A voice calls from the door.', 'Another sorcerer lands nearby.'])
      expect(mentionedGroup(m), m).not.toBeNull()
    expect(mentionedGroup('Liesel sits down and eats.')).toBeNull()
  })
})

describe('pronouns in the cast lists', () => {
  it('reads them from the sheet and shows them next to the name', async () => {
    const { pronounsOf, originalsSection } = await import('../src/main/chat/promptBuilder')
    expect(pronounsOf('Name: Quinn.\nGender: nonbinary (they/them).')).toBe('they/them')
    expect(pronounsOf('- **Pronouns:** She/Her')).toBe('she/her')
    expect(pronounsOf('Role: teacher.')).toBe('')
    const text = originalsSection([{ name: 'Quinn Merrow', summary: 'Gender: nonbinary (they/them).\nRole: Second-year scout.' }], 'Liesel')!
    expect(text).toContain('- Quinn Merrow (they/them): Second-year scout.')
    expect(text).toContain('no reason to bring someone in')
  })
})

describe('only real arrivals count', () => {
  it('ignores spoken words and sentences where nobody shows up', () => {
    expect(mentionedGroup('Liesel blushes. "You don\'t just say that to someone you just met" She says quietly.')).toBeNull()
    expect(mentionedGroup('Liesel follows Corvin. "Will my classmates like me?"')).toBeNull()
    expect(mentionedGroup('Liesel thinks about someone she used to know.')).toBeNull()
    expect(mentionedGroup('Liesel sits with her classmates.')).toBeNull()
    expect(mentionedGroup('Someone knocks.')).not.toBeNull()
    expect(mentionedGroup('As she is about to walk in she hears a couple other students at the end of the hall.')).not.toBeNull()
  })
})
