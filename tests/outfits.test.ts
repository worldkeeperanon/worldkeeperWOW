import { describe, expect, it } from 'vitest'
import { buildPages, castFor, outfitsAt, outfitsByMessage, type NovelMessage } from '../src/shared/novelScene'
import { cleanOutfitLabel, outfitFromTag, outfitPromptList, outfitSet, outfitsOf, pictureFor } from '../src/shared/outfits'
import { labelParts, parseNarration } from '../src/shared/narration'
import { outfitSection } from '../src/main/chat/promptBuilder'

// Mira: usual look (portrait has no outfit) with a happy face, plus a pajamas set and a uniform set.
const mira = {
  characterId: 'm',
  name: 'Mira Vale',
  aliases: [],
  portraitUrl: 'img:mira',
  isPersona: false,
  expressions: [
    { label: 'happy', url: 'img:mira-happy' },
    { label: 'happy', url: 'img:mira-pj-happy', outfit: 'pajamas' },
    { label: 'angry', url: 'img:mira-uni-angry', outfit: 'uniform' }
  ],
  outfitPictures: [{ outfit: 'pajamas', url: 'img:mira-pj' }]
}
const tomas = { characterId: 't', name: 'Tomás Reyes', aliases: [], portraitUrl: 'img:tomas', isPersona: false }
const chars = [mira, tomas]

const ai = (id: string, content: string): NovelMessage => ({ id, role: 'assistant', content, speakerName: null, speakerPortrait: null })
const you = (id: string, content: string): NovelMessage => ({ id, role: 'user', content, speakerName: 'Rook', speakerPortrait: null })

describe('outfit sets', () => {
  it('lists outfits and builds each set', () => {
    expect(outfitsOf(mira)).toEqual(['usual', 'pajamas', 'uniform'])
    expect(outfitsOf(tomas)).toEqual([])
    expect(outfitSet(mira, null)).toEqual({ base: 'img:mira', expressions: [mira.expressions[0]] })
    expect(outfitSet(mira, 'pajamas').base).toBe('img:mira-pj')
    // No plain uniform picture: its first expression stands in.
    expect(outfitSet(mira, 'uniform').base).toBe('img:mira-uni-angry')
    // An outfit with no pictures (deleted since) falls back to the usual look.
    expect(outfitSet(mira, 'swimsuit').base).toBe('img:mira')
    expect(pictureFor(mira, 'pajamas', 'happy', '')).toEqual({ url: 'img:mira-pj-happy', expression: 'happy' })
    // A face the outfit has no picture for shows the outfit's plain picture, never another outfit.
    expect(pictureFor(mira, 'pajamas', 'angry', '')).toEqual({ url: 'img:mira-pj', expression: null })
  })

  it('treats the portrait outfit as the usual look', () => {
    const kai = { portraitUrl: 'img:kai', portraitOutfit: 'uniform', expressions: [{ label: 'sad', url: 'img:kai-sad' }], outfitPictures: [{ outfit: 'casual', url: 'img:kai-casual' }] }
    expect(outfitsOf(kai)).toEqual(['uniform', 'casual'])
    expect(pictureFor(kai, null, 'sad', '').url).toBe('img:kai-sad')
    expect(pictureFor(kai, 'casual', 'sad', '').url).toBe('img:kai-casual')
  })

  it('reads outfit tags and words', () => {
    expect(cleanOutfitLabel('  School_Uniform!! ')).toBe('school uniform')
    expect(outfitFromTag('PJs', ['usual', 'pajamas'])).toBe('pajamas')
    expect(outfitFromTag('her school uniform', ['uniform'])).toBe('uniform')
    expect(outfitFromTag('armor', ['pajamas'])).toBeNull()
  })

  it('parses (Name) [expression] [outfit: x] labels', () => {
    expect(labelParts('(Mira) [happy] [outfit: pajamas]')).toEqual({ name: 'Mira', expression: 'happy', outfit: 'pajamas' })
    expect(labelParts('(Mira) [outfit: pajamas]')).toEqual({ name: 'Mira', expression: null, outfit: 'pajamas' })
    expect(labelParts('(Mira) [outfit: pajamas] [angry]')).toEqual({ name: 'Mira', expression: 'angry', outfit: 'pajamas' })
    expect(parseNarration('(Mira) [wearing: uniform]\n"Hi."')[0]).toMatchObject({ speaker: 'Mira', outfit: 'uniform' })
  })
})

describe('outfits on the stage', () => {
  const messages = [
    ai('a1', '(Mira) [happy]\n"Morning!"'),
    you('u1', 'Time for bed.'),
    ai('a2', '(Narrator)\nMira changes into her pajamas and yawns.\n\n(Mira) [happy]\n"Night night."'),
    you('u2', 'Next morning, I knock.'),
    ai('a3', '(Narrator)\nTomás stares at the uniform on the hook.\n\n(Mira)\n"Five more minutes."'),
    ai('a4', '(Mira) [angry] [outfit: uniform]\n"Fine, I\'m up!"')
  ]
  const pages = buildPages(messages, 'Rook')
  const at = (id: string) => pages.findIndex((p) => p.messageId === id && p.speaker === 'Mira')

  it('follows changes of clothes in the story', () => {
    expect(outfitsAt(pages, at('a1'), chars).get('m')).toBeUndefined()
    expect(castFor(pages, at('a1'), chars).find((c) => c.name === 'Mira Vale')).toMatchObject({ portraitUrl: 'img:mira-happy', outfit: 'usual' })
    // Narration with a change-of-clothes word switches the set; her face stays happy.
    expect(castFor(pages, at('a2'), chars).find((c) => c.name === 'Mira Vale')).toMatchObject({ portraitUrl: 'img:mira-pj-happy', outfit: 'pajamas' })
    // "stares at the uniform" is not a change; she stays in pajamas (plain picture, new message).
    expect(castFor(pages, at('a3'), chars).find((c) => c.name === 'Mira Vale')).toMatchObject({ portraitUrl: 'img:mira-pj', outfit: 'pajamas' })
    // The narrator's tag.
    expect(castFor(pages, at('a4'), chars).find((c) => c.name === 'Mira Vale')).toMatchObject({ portraitUrl: 'img:mira-uni-angry', outfit: 'uniform' })
  })

  it('lets you choose by hand', () => {
    const choices = { pinned: [], hidden: {}, outfits: { m: 'pajamas' } }
    expect(castFor(pages, at('a4'), chars, choices).find((c) => c.name === 'Mira Vale')).toMatchObject({ portraitUrl: 'img:mira-pj', outfit: 'pajamas' })
    expect(outfitsByMessage(pages, chars).get('a3')?.get('m')).toBe('pajamas')
    expect(outfitsByMessage(pages, chars).get('a1')?.get('m')).toBeUndefined()
  })

  it('asks the narrator to tag changes, briefly', () => {
    const list = outfitPromptList(chars)
    expect(list).toEqual([{ name: 'Mira Vale', outfits: ['usual', 'pajamas', 'uniform'] }])
    const text = outfitSection(list, 'Rook')!
    expect(text).toContain('- Mira Vale: usual, pajamas, uniform')
    expect(text).toContain('(Mira) [outfit: pajamas]')
    expect(outfitSection([], 'Rook')).toBeNull()
  })
})
