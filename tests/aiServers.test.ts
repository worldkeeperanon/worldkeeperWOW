import { expect, it } from 'vitest'
import { AI_SERVER_ORDER, AI_SERVERS, aiServer, needsModel } from '../src/shared/aiServers'
import { DEFAULT_SAMPLERS, samplerFields } from '../src/shared/samplers'

it('lists every server type once, each with a web address', () => {
  expect(new Set(AI_SERVER_ORDER)).toEqual(new Set(Object.keys(AI_SERVERS)))
  for (const p of AI_SERVER_ORDER) expect(() => new URL(AI_SERVERS[p].url)).not.toThrow()
  expect(AI_SERVERS.ollama.url).toBe('http://localhost:11434/v1')
  expect(AI_SERVERS.lmstudio.url).toBe('http://localhost:1234/v1')
})

it('asks for a model only where the server needs one', () => {
  expect(needsModel('koboldcpp')).toBe(false)
  expect(needsModel('lmstudio')).toBe(false)
  expect(needsModel('ollama')).toBe(true)
  expect(needsModel('openrouter')).toBe(true)
  expect(needsModel('openai-compatible')).toBe(true)
  expect(aiServer('unknown').label).toBe(AI_SERVERS['openai-compatible'].label)
})

it('sends KoboldCpp-only dials to KoboldCpp alone', () => {
  const s = { ...DEFAULT_SAMPLERS, preset: 'custom' as const, topP: 0.9 }
  expect(samplerFields(s, 'koboldcpp')).toHaveProperty('min_p')
  expect(samplerFields(s, 'ollama')).toEqual({ top_p: 0.9 })
})
