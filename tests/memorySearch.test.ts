import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { keywordScores, stem, words } from '../src/main/search/keywordSearch'
import { combine, meaningScores, memoryKey, allRecords, searchText } from '../src/main/search/memorySearch'
import { LocalEmbedder } from '../src/main/search/embedders'
import { pickMemories } from '../src/main/chat/memoryPicker'
import type { MemoryKind, MemoryRecordView, WorldMemoryView } from '../src/shared/types'

function rec(kind: MemoryKind, title: string, body: string, extra: Partial<MemoryRecordView> = {}): MemoryRecordView {
  return { id: title, kind, title, subtitle: '', body, notes: [], sources: [], createdAt: '', ...extra }
}

// A small world where most memories are never named in the scenes below.
export const WORLD: WorldMemoryView = {
  characters: [
    rec('character', 'Mira Vance', 'Tavern keeper of the Gilded Eel with red hair; knows every rumour in Port Salt.'),
    rec('character', 'Tomas Reed', 'Young fisherman, terrified of the sea since his father drowned.'),
    rec('character', 'Old Hesk', 'Blind lighthouse keeper who talks to gulls and predicts storms.'),
    rec('character', 'Captain Ilsa Dorne', 'Smuggler captain of the Black Heron, owes money to the harbour guild.')
  ],
  locations: [
    rec('location', 'The Gilded Eel', 'A noisy tavern by the docks, famous for eel pie and cheap ale.'),
    rec('location', 'Saltspire Lighthouse', 'A crumbling tower on the northern cliffs; its lamp has been dark for a year.'),
    rec('location', 'The Sunken Chapel', 'A drowned temple visible at low tide, said to hold the bones of saints.')
  ],
  factions: [rec('faction', 'The Harbour Guild', 'Controls trade and taxes in Port Salt; ruthless with debtors.')],
  lore: [
    rec('lore', 'Kurogane', 'A cursed katana forged three centuries ago; it hums when blood is near.'),
    rec('lore', 'The Drowned Bell', 'Folk say a bell rings under the waves before a great storm.'),
    rec('lore', 'Tide Magic', 'Rare sorcery drawing power from the moon and the tides; forbidden by the Guild.')
  ],
  relationships: [rec('relationship', 'Mira Vance → sister of → Tomas Reed', 'They share the tavern loft.', { related: ['Mira Vance', 'Tomas Reed'] })],
  events: [
    rec('event', 'The lighthouse went dark', 'One stormy night the Saltspire lamp failed and two ships wrecked.'),
    rec('event', 'Ilsa sold stolen silk', 'Captain Dorne sold stolen silk to a Guild clerk.')
  ],
  worldState: [rec('world_state', 'World: season', 'Late autumn, storms every few days.')],
  knowledge: [rec('knowledge', 'Tomas believes the bell is real', 'He heard it the night his father died.', { related: ['Tomas Reed'] })],
  threads: []
}

describe('keyword search', () => {
  it('treats forms of a word as the same word', () => {
    expect(stem('swords')).toBe(stem('sword'))
    expect(stem('burning')).toBe(stem('burned'))
    expect(stem('cities')).toBe(stem('city'))
    expect(words('The ships were wrecked!')).toEqual([stem('ships'), stem('wrecked')])
  })

  it('finds memories by words in their description, not just their name', () => {
    const docs = allRecords(WORLD).map((r) => ({ key: memoryKey(r), text: searchText(r) }))
    const scores = keywordScores(docs, ['We need a bite to eat. Is there any eel pie left?'])
    const best = [...scores.entries()].sort((a, b) => b[1] - a[1])[0][0]
    expect(best).toBe('location:The Gilded Eel')
  })

  it('finds nothing for a scene with no meaningful words', () => {
    const docs = allRecords(WORLD).map((r) => ({ key: memoryKey(r), text: searchText(r) }))
    expect(keywordScores(docs, ['Oh, okay. Yes.']).size).toBe(0)
  })
})

describe('combining scores', () => {
  it('lets either meaning or keywords find a memory, and both count most', () => {
    const c = combine(new Map([['a', 0.6], ['b', 0.5]]), new Map([['b', 0.5], ['c', 0.5]]))
    expect(c.get('a')).toBeCloseTo(0.6)
    expect(c.get('b')!).toBeGreaterThan(0.6)
    expect(c.get('c')).toBeCloseTo(0.425)
  })

  it('scores memories by how much they stand out from the rest', () => {
    const v = (x: number) => Float32Array.from([x, Math.sqrt(1 - x * x)])
    const vectors = new Map([['close', v(0.95)], ['far1', v(0.2)], ['far2', v(0.25)], ['far3', v(0.15)]])
    const scores = meaningScores(vectors, [v(1)])
    expect(scores.get('close')).toBeGreaterThan(0.3)
    expect(scores.has('far1')).toBe(false)
  })
})

describe('picking related memories', () => {
  it('adds memories that fit the scene after the named ones', () => {
    const relevance = new Map([['lore:Kurogane', 0.8], ['location:The Sunken Chapel', 0.1]])
    const picked = pickMemories(WORLD, 'Mira watches the old blade in your hand.', 400, (l) => Math.ceil(l.length / 3.5), relevance)
    const why = Object.fromEntries(picked.picks.map((p) => [p.title, p.why]))
    expect(why['Mira Vance']).toBe('named')
    expect(why['Kurogane']).toBe('related')
    expect(why['The Sunken Chapel']).not.toBe('related')
    // Related ones come before the recent events.
    const order = picked.picks.map((p) => p.why)
    expect(order.indexOf('related')).toBeLessThan(order.indexOf('recent'))
  })

  it('uses keyword search when no scores are given', () => {
    const picked = pickMemories(WORLD, 'The tower on the northern cliffs has been dark for so long.', 2000, (l) => Math.ceil(l.length / 3.5))
    expect(picked.picks.find((p) => p.title === 'Saltspire Lighthouse')?.why).toBe('related')
  })
})

// Runs only where the real model files are available (set WK_TEST_MODEL to their folder).
const MODEL = process.env.WK_TEST_MODEL ?? ''
describe.skipIf(!MODEL || !existsSync(MODEL))('meaning search with the built-in model', () => {
  const embedder = new LocalEmbedder(MODEL)
  const records = allRecords(WORLD)
  async function related(scene: string[]): Promise<string[]> {
    const vectors = new Map<string, Float32Array>()
    const made = await embedder.embed(records.map(searchText), 'passage')
    records.forEach((r, i) => vectors.set(memoryKey(r), made[i]))
    const meaning = meaningScores(vectors, await embedder.embed(scene, 'query'))
    const docs = records.map((r) => ({ key: memoryKey(r), text: searchText(r) }))
    const scores = combine(meaning, keywordScores(docs, scene))
    return [...scores.entries()].filter(([, s]) => s >= 0.3).sort((a, b) => b[1] - a[1]).map(([k]) => k)
  }

  it('finds memories that share no words with the scene', { timeout: 60_000 }, async () => {
    const found = await related(['You draw the old blade. It vibrates faintly, as if it can smell the wound on your arm.'])
    expect(found[0]).toBe('lore:Kurogane')
  })

  it('finds a place by what happens there', { timeout: 60_000 }, async () => {
    const found = await related(["I'm starving and I could really use a drink. Where do sailors go around here?"])
    expect(found.slice(0, 2)).toContain('location:The Gilded Eel')
  })

  it('finds lore by its meaning', { timeout: 60_000 }, async () => {
    const found = await related(['Far beneath the waves, something chimes. Dark clouds gather on the horizon.'])
    expect(found.slice(0, 3)).toContain('lore:The Drowned Bell')
  })
})

describe('part of a name', () => {
  it('finds a character by first or last name, but not by a title or a lowercase word', async () => {
    const { mentionsNamePart } = await import('../src/main/chat/memoryPicker')
    expect(mentionsNamePart('Mira laughs.', 'Mira Vance')).toBe(true)
    expect(mentionsNamePart('Hesk turns his head.', 'Old Hesk')).toBe(true)
    expect(mentionsNamePart('An old man waits.', 'Old Hesk')).toBe(false)
    expect(mentionsNamePart('The captain shouts.', 'Captain Ilsa Dorne')).toBe(false)
    expect(mentionsNamePart('Dorne shouts.', 'Captain Ilsa Dorne')).toBe(true)
    expect(mentionsNamePart('Reed.', 'Reed')).toBe(false)
  })
})
