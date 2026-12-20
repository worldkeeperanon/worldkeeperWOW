import { describe, expect, it } from 'vitest'
import { labelOf, labelParts, parseNarration } from '../src/shared/narration'

const SAMPLE = `(Narrator)
The comment hits Corvin like a bolt of lightning.

(Aurel Corvin)
(He lets out a dramatic, wounded gasp)
"Tamed?! I am a wild stallion!"

(Narrator)
He laughs, but his stride is light.

The room is a sanctuary of warmth.

(June Calder)
(Giggling, her eyes dancing)
"Oh, I can see it now!"`

describe('narration parser', () => {
  it('splits labelled blocks and keeps actions apart from speech', () => {
    const blocks = parseNarration(SAMPLE)
    expect(blocks.map((b) => b.speaker)).toEqual(['Narrator', 'Aurel Corvin', 'Narrator', 'June Calder'])
    expect(blocks[1].lines).toEqual([
      { kind: 'action', text: 'He lets out a dramatic, wounded gasp' },
      { kind: 'text', text: '"Tamed?! I am a wild stallion!"' }
    ])
    // Paragraphs inside a block are kept.
    expect(blocks[2].lines.map((l) => l.text)).toEqual(['He laughs, but his stride is light.', '', 'The room is a sanctuary of warmth.'])
  })

  it('treats a short bracketed line right after a label as an action, not a new speaker', () => {
    const blocks = parseNarration('(Mira)\n(Sighs)\n"Fine."')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].lines[0]).toEqual({ kind: 'action', text: 'Sighs' })
  })

  it('accepts other label styles and rejects sentences', () => {
    expect(labelOf('**Mira:**')).toBe('Mira')
    expect(labelOf('[Captain of the Guard]')).toBe('Captain of the Guard')
    expect(labelOf('Narrator:')).toBe('Narrator')
    expect(labelOf('(She turns away.)')).toBeNull()
    expect(labelOf('(giggling)')).toBeNull()
    expect(labelOf('"Hello."')).toBeNull()
  })

  it('leaves text without labels as one plain block', () => {
    const blocks = parseNarration('*She waves.* "Hi there."')
    expect(blocks).toEqual([{ speaker: null, expression: null, lines: [{ kind: 'text', text: '*She waves.* "Hi there."' }] }])
  })

  it('reads expression tags on labels and keeps them out of the name', () => {
    expect(labelParts('(Mira) [angry]')).toMatchObject({ name: 'Mira', expression: 'angry' })
    expect(labelParts('(Mira)[smiling softly]')).toMatchObject({ name: 'Mira', expression: 'smiling softly' })
    expect(labelParts('(Mira Vale, angry)')).toMatchObject({ name: 'Mira Vale', expression: 'angry' })
    expect(labelParts('(Mira: happy)')).toMatchObject({ name: 'Mira', expression: 'happy' })
    expect(labelParts('(Mira - sad)')).toMatchObject({ name: 'Mira', expression: 'sad' })
    expect(labelParts('(Mira | battle-ready)')).toMatchObject({ name: 'Mira', expression: 'battle-ready' })
    expect(labelParts('**Mira:** [smug]')).toMatchObject({ name: 'Mira', expression: 'smug' })
    expect(labelParts('(Mira)')).toMatchObject({ name: 'Mira', expression: null })
    // Not labels: a sentence, or a "tag" that is really a name.
    expect(labelParts('(She turns away, angry)')).toBeNull()
    expect(labelParts('(Mira, Tomas)')).toBeNull()
    const blocks = parseNarration('(Narrator)\nRain.\n\n(Mira) [angry]\n(She glares)\n"Out."')
    expect(blocks.map((b) => [b.speaker, b.expression])).toEqual([
      ['Narrator', null],
      ['Mira', 'angry']
    ])
    expect(blocks[1].lines[0]).toEqual({ kind: 'action', text: 'She glares' })
  })
})
