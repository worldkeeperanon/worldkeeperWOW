import { describe, expect, it } from 'vitest'
import { buildPages, castFor, isPlaceholderName, mentionedIn, startOfLatestReply, type NovelMessage } from '../src/shared/novelScene'

const mira = { characterId: 'm', name: 'Mira Vale', aliases: ['the Lantern Witch'], portraitUrl: 'img:mira', isPersona: false }
const tomas = { characterId: 't', name: 'Tomás Reyes', aliases: [], portraitUrl: 'img:tomas', isPersona: false }
const sage = { characterId: 'e', name: 'Rook', aliases: [], portraitUrl: 'img:rook', isPersona: true }
const chars = [mira, tomas, sage]

const user = (id: string, content: string, speakerName = 'Rook'): NovelMessage => ({
  id,
  role: 'user',
  content,
  speakerName,
  speakerPortrait: null
})
const reply = (id: string, content: string): NovelMessage => ({ id, role: 'assistant', content, speakerName: null, speakerPortrait: null })

const story = [
  user('u1', 'I knock on the tower door.'),
  reply(
    'a1',
    '(Narrator)\nThe door creaks open.\n\nA woman with a lantern steps out.\n\n(Mira)\n(She raises the lantern)\n"Who sent you?"\n\n(Tomás)\n"Easy, Mira."'
  )
]

describe('visual novel pages', () => {
  it('cuts a reply at speaker labels and blank lines', () => {
    const pages = buildPages(story, 'You')
    expect(pages.map((p) => [p.messageId, p.speaker, p.first])).toEqual([
      ['u1', 'Rook', true],
      ['a1', null, true],
      ['a1', null, false],
      ['a1', 'Mira', false],
      ['a1', 'Tomás', false]
    ])
    expect(pages[3].lines.map((l) => l.kind)).toEqual(['action', 'text'])
    expect(new Set(pages.map((p) => p.key)).size).toBe(pages.length)
  })

  it('shows a reply without labels as narrator pages, one per paragraph', () => {
    const pages = buildPages([reply('a', 'Rain.\n\nMore rain.')], 'You')
    expect(pages.map((p) => [p.speaker, p.lines[0].text])).toEqual([
      [null, 'Rain.'],
      [null, 'More rain.']
    ])
  })

  it('gives an empty reply one page, so a reply that is still starting can be shown', () => {
    expect(buildPages([reply('a', '')], 'You')).toHaveLength(1)
  })

  it('starts at the newest reply, or at the end when you wrote last', () => {
    const pages = buildPages(story, 'You')
    expect(startOfLatestReply(pages)).toBe(1)
    expect(startOfLatestReply(buildPages([...story, user('u2', 'Hi')], 'You'))).toBe(5)
    expect(startOfLatestReply([])).toBe(0)
  })
})

describe('who stands on the stage', () => {
  const pages = buildPages(story, 'You')
  const names = (i: number) => castFor(pages, i, chars).map((c) => `${c.name}${c.speaking ? '*' : ''}`)

  it('brings characters on as the story reaches them, with the speaker highlighted', () => {
    expect(names(0)).toEqual(['Rook*'])
    expect(names(1)).toEqual([]) // the narrator talks: nobody on stage
    expect(names(2)).toEqual([])
    expect(names(3)).toEqual(['Rook', 'Mira Vale*'])
    expect(names(4)).toEqual(['Rook', 'Mira Vale', 'Tomás Reyes*'])
  })

  it('uses portraits, and keeps a spot for characters without one', () => {
    const p = buildPages([reply('a', '(Stranger)\n"Halt."')], 'You')
    const cast = castFor(p, 0, chars)
    expect(cast).toEqual([{ key: 'n:stranger', name: 'Stranger', portraitUrl: null, expression: null, speaking: true, isPlayer: false }])
    expect(castFor(pages, 3, chars).find((c) => c.name === 'Mira Vale')?.portraitUrl).toBe('img:mira')
    expect(castFor(pages, 0, chars)[0].portraitUrl).toBe('img:rook')
  })

  it('brings on characters the narrator names once a character speaks', () => {
    const p = buildPages([reply('a', '(Narrator)\nMira and the stranger wait by the gate.\n\n(Tomás)\n"Late again."')], 'You')
    expect(castFor(p, 0, chars)).toEqual([])
    expect(castFor(p, 1, chars).map((c) => c.name)).toEqual(['Mira Vale', 'Tomás Reyes'])
  })

  it('never gives the narrator a portrait, however the label is written', () => {
    for (const label of ['Narrator', 'The Narrator', 'Narration']) {
      const p = buildPages([reply('a', `(${label})\nRain falls.`)], 'You')
      expect(p[0].speaker).toBeNull()
      expect(castFor(p, 0, chars)).toEqual([])
    }
  })

  it('keeps the whole group on stage across messages in a scene', () => {
    const later = [...story, user('u2', 'I step inside.'), reply('a2', '(Mira)\n"Sit."'), user('u3', 'Thanks.')]
    const p = buildPages(later, 'You')
    // Tomás has not spoken for two messages, but he is still in the scene.
    expect(castFor(p, p.length - 1, chars).map((c) => `${c.name}${c.speaking ? '*' : ''}`)).toEqual(['Rook*', 'Mira Vale', 'Tomás Reyes'])
  })

  it('lets characters who have been quiet for a few exchanges leave the stage', () => {
    const quiet = [1, 2, 3].flatMap((n) => [user(`q${n}`, 'I walk on.'), reply(`r${n}`, '(Narrator)\nThe road goes on.')])
    const p = buildPages([...story, ...quiet, user('u9', 'Hello?')], 'You')
    expect(castFor(p, p.length - 1, chars).map((c) => c.name)).toEqual(['Rook'])
  })

  it('shows at most four, always including the speaker', () => {
    const many = ['A', 'B', 'C', 'D', 'E'].map((n) => `(${n}x)\n"Hi."`).join('\n\n')
    const p = buildPages([reply('a', many)], 'You')
    const cast = castFor(p, p.length - 1, chars)
    expect(cast).toHaveLength(4)
    expect(cast.find((c) => c.speaking)?.name).toBe('Ex')
  })
})

describe('names in narration', () => {
  it('finds full names, aliases and unique first names as whole words', () => {
    expect(mentionedIn('The Lantern Witch smiles.', chars)).toEqual([mira])
    expect(mentionedIn('Tomas looks at Mira.', chars)).toEqual([tomas, mira])
    expect(mentionedIn('Miranda waves.', chars)).toEqual([])
    // Only the main name gives a first name: "Lantern" alone is not Mira.
    expect(mentionedIn('Lantern light spills out.', chars)).toEqual([])
  })
})

describe('expressions on stage', () => {
  const pics = (who: string, ...labels: string[]) => labels.map((label) => ({ label, url: `img:${who}-${label}` }))
  const mira2 = { ...mira, expressions: pics('mira', 'happy', 'angry', 'sad') }
  const rook2 = { ...sage, expressions: pics('rook', 'happy') }
  const cast2 = [mira2, tomas, rook2]
  const face = (p: ReturnType<typeof buildPages>, i: number, name: string) => {
    const m = castFor(p, i, cast2).find((c) => c.name === name)
    return m ? `${m.expression ?? 'portrait'}:${m.portraitUrl}` : 'off stage'
  }

  it("uses the narrator's tag, mapping words like furious onto a picture she has", () => {
    const p = buildPages([reply('a', '(Mira) [furious]\n"Get out."')], 'You')
    expect(p[0].expression).toBe('furious')
    expect(face(p, 0, 'Mira Vale')).toBe('angry:img:mira-angry')
  })

  it('guesses from the action when there is no tag, but not from what is said', () => {
    const p = buildPages([reply('a', '(Mira)\n(She grins)\n"I am not sad at all."')], 'You')
    expect(face(p, 0, 'Mira Vale')).toBe('happy:img:mira-happy')
    const q = buildPages([reply('a', '(Mira)\n"I am not sad at all."')], 'You')
    expect(face(q, 0, 'Mira Vale')).toBe('portrait:img:mira')
  })

  it('keeps an expression while the character is quiet, and resets when they speak again plainly', () => {
    const p = buildPages(
      [
        reply('a1', '(Mira) [angry]\n"No."\n\n(Tomás)\n"Easy."'),
        user('u1', 'I smile at them both.'),
        reply('a2', '(Mira)\n"Fine."')
      ],
      'You'
    )
    expect(face(p, 1, 'Mira Vale')).toBe('angry:img:mira-angry') // Tomás talks, Mira still angry
    expect(face(p, 2, 'Rook')).toBe('happy:img:rook-happy') // your persona smiles
    expect(face(p, 3, 'Mira Vale')).toBe('portrait:img:mira') // new message, no tag
  })

  it('reads a narrator sentence about one character', () => {
    const p = buildPages([reply('a', '(Narrator)\nMira scowls at the door. Tomás laughs.\n\n(Tomás)\n"Relax."')], 'You')
    expect(face(p, 1, 'Mira Vale')).toBe('angry:img:mira-angry')
  })
})

describe('wrong characters on stage (crows / Who\'s here)', () => {
  const odile = { characterId: 'odile', name: 'Odile Dray', aliases: ['Meimei', 'crows', 'Bird Strike'], portraitUrl: 'img:odile', isPersona: false }
  const corvin = { characterId: 'g', name: 'Aurel Corvin', aliases: [], portraitUrl: 'img:corvin', isPersona: false }
  const saskia = { characterId: 'r', name: 'Saskia Morvane', aliases: [], portraitUrl: 'img:saskia', isPersona: true }
  const cast3 = [odile, corvin, saskia]

  it('a plain lowercase word such as "crows" is not a nickname', () => {
    expect(mentionedIn('She notices crows circling above.', cast3)).toEqual([])
    expect(mentionedIn('Meimei waves.', cast3)).toEqual([odile])
    expect(mentionedIn('A crow dives: Bird Strike!', cast3)).toEqual([odile])
  })

  const scene = [
    reply('a', 'As Saskia collapses, she notices crows circling above. A figure approaches.'),
    user('b', '"Who are you?"', 'Saskia Morvane'),
    reply('c', '(Aurel Corvin)\n"Just a passing teacher."')
  ]

  it('the crows opening no longer brings Odile Dray', () => {
    const pages = buildPages(scene, 'Saskia Morvane')
    const names = castFor(pages, pages.length - 1, cast3).map((m) => m.name)
    expect(names).toEqual(['Saskia Morvane', 'Aurel Corvin'])
  })

  it('a pinned character stays on stage, a taken-off one stays off until named again', () => {
    const pages = buildPages(scene, 'Saskia Morvane')
    const end = pages.length - 1
    expect(castFor(pages, end, cast3, { pinned: ['odile'], hidden: {} }).map((m) => m.name)).toEqual([
      'Saskia Morvane',
      'Aurel Corvin',
      'Odile Dray'
    ])
    expect(castFor(pages, end, cast3, { pinned: [], hidden: { g: 'c' } }).map((m) => m.name)).toEqual(['Saskia Morvane'])
    const later = buildPages([...scene, user('d', '"Fine."', 'Saskia Morvane'), reply('e', '(Aurel Corvin)\n"Great!"')], 'Saskia Morvane')
    expect(castFor(later, later.length - 1, cast3, { pinned: [], hidden: { g: 'c' } }).map((m) => m.name)).toContain('Aurel Corvin')
  })
})

describe('a stand-in such as (Stranger)', () => {
  const odile = { characterId: 'odile', name: 'Odile Dray', aliases: [], portraitUrl: 'img:odile', isPersona: false }
  const saskia = { characterId: 'r', name: 'Saskia Morvane', aliases: [], portraitUrl: 'img:saskia', isPersona: true }
  const all = [odile, saskia]

  it('knows stand-in labels', () => {
    expect(isPlaceholderName('Stranger')).toBe(true)
    expect(isPlaceholderName('The Mysterious Woman')).toBe(true)
    expect(isPlaceholderName('???')).toBe(true)
    expect(isPlaceholderName('Old Teodor')).toBe(false)
    expect(isPlaceholderName('The')).toBe(false)
  })

  it('leaves the stage once the named character arrives', () => {
    const msgs = [
      user('a', 'A white-haired woman approaches.', 'Saskia Morvane'),
      reply('b', '(Stranger)\n"You look awful, kid."'),
      user('c', '"Those crows are yours."', 'Saskia Morvane'),
      reply('d', '(Odile Dray)\n"Sharp."')
    ]
    const pages = buildPages(msgs, 'Saskia Morvane')
    expect(castFor(pages, 1, all).map((m) => m.name)).toEqual(['Saskia Morvane', 'Stranger'])
    expect(castFor(pages, pages.length - 1, all).map((m) => m.name)).toEqual(['Saskia Morvane', 'Odile Dray'])
  })

  it('stays when it keeps talking after the named character arrived', () => {
    const msgs = [reply('a', '(Stranger)\n"Hm."'), reply('b', '(Odile Dray)\n"Hello."\n\n(Stranger)\n"Still here."')]
    const pages = buildPages(msgs, 'Saskia Morvane')
    expect(castFor(pages, pages.length - 1, all).map((m) => m.name)).toContain('Stranger')
  })
})

describe('a capitalised nickname written as a plain word', () => {
  const rosalind = { characterId: 'n', name: 'Rosalind Penn', aliases: ['Penn', 'Resonance', 'Rag Puppet Technique'], portraitUrl: 'img:n', isPersona: false }
  it('"a humming resonance" does not bring Rosalind on stage', () => {
    expect(mentionedIn('A soft, humming resonance ripples through the air.', [rosalind])).toEqual([])
    expect(mentionedIn('She hammers a nail: Resonance!', [rosalind])).toEqual([rosalind])
    expect(mentionedIn('Penn grins.', [rosalind])).toEqual([rosalind])
    expect(mentionedIn('rosalind grins.', [rosalind])).toEqual([rosalind])
  })
})

it('nicknames with a hyphen or full stop still match', () => {
  const k = { characterId: 'k', name: 'Edric Hollis', aliases: ['Ten-Shadows', 'Mr. N'], portraitUrl: 'img:k', isPersona: false }
  expect(mentionedIn('Then Ten-Shadows answered.', [k])).toEqual([k])
  expect(mentionedIn('Then Mr. N answered.', [k])).toEqual([k])
})
