import { describe, expect, it } from 'vitest'
import { cleanExpressionLabel, expressionFromTag, guessExpression, pickExpression, withoutSpeech } from '../src/shared/expressions'

describe('expressions', () => {
  it('cleans labels', () => {
    expect(cleanExpressionLabel('  Very_Angry!! ')).toBe('very angry')
    expect(cleanExpressionLabel('Battle-Ready')).toBe('battle-ready')
    expect(cleanExpressionLabel('x'.repeat(50))).toHaveLength(30)
  })

  it('reads tags: exact labels, words that mean the same, and nothing for unknown ones', () => {
    const have = ['happy', 'angry', 'battle-ready']
    expect(expressionFromTag('Angry', have)).toBe('angry')
    expect(expressionFromTag('grinning', have)).toBe('happy')
    expect(expressionFromTag('quietly furious', have)).toBe('angry')
    expect(expressionFromTag('battle-ready', have)).toBe('battle-ready')
    expect(expressionFromTag('sad', have)).toBeNull()
    expect(expressionFromTag('', have)).toBeNull()
  })

  it('guesses only expressions the character has, first word wins', () => {
    expect(guessExpression('She blushes, then smiles.', ['happy', 'embarrassed'])).toBe('embarrassed')
    expect(guessExpression('She blushes, then smiles.', ['happy'])).toBe('happy')
    expect(guessExpression('She waits.', ['happy'])).toBeNull()
    // A typed label is found by its own words.
    expect(guessExpression('He looks battle-ready.', ['battle-ready'])).toBe('battle-ready')
  })

  it('ignores quoted speech', () => {
    expect(withoutSpeech('She shrugs. "I am not afraid."').trim()).toBe('She shrugs.')
  })

  it('picks the tag first, then the guess, else nothing', () => {
    const pics = [
      { label: 'happy', url: 'h' },
      { label: 'sad', url: 's' }
    ]
    expect(pickExpression(pics, 'sad', 'She smiles')?.url).toBe('s')
    expect(pickExpression(pics, 'weird', 'She smiles')?.url).toBe('h')
    expect(pickExpression(pics, null, 'She waits')).toBeNull()
    expect(pickExpression([], 'sad', '')).toBeNull()
  })
})

describe('asking the narrator for tags', () => {
  it('lists characters with expression pictures, never your own character', async () => {
    const { expressionSection } = await import('../src/main/chat/promptBuilder')
    const text = expressionSection(
      [
        { name: 'Mira Vale', labels: ['happy', 'angry', 'happy'] },
        { name: 'Rook', labels: ['smug'] },
        { name: 'Tomás', labels: [] }
      ],
      'Rook'
    )!
    expect(text).toContain('- Mira Vale: happy, angry')
    expect(text).toContain('Example: (Mira) [happy]')
    expect(text).not.toContain('Rook')
    expect(text).not.toContain('Tomás')
    expect(expressionSection([{ name: 'Rook', labels: ['smug'] }], 'Rook')).toBeNull()
  })
})
