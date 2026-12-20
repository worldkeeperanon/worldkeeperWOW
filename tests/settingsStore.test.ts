import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsStore, type SecretBox } from '../src/main/settings/settingsStore'

// A fake "encryption" for tests: just reverses the string.
const fakeSecrets: SecretBox = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from([...s].reverse().join('')).toString('base64'),
  decrypt: (s) => [...Buffer.from(s, 'base64').toString()].reverse().join('')
}

let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'wk-settings-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('saves settings and never writes the API key in plain text', async () => {
  const file = join(dir, 'settings.json')
  const store = new SettingsStore(file, fakeSecrets)
  await store.load()
  expect(store.get().ai.preset).toBe('koboldcpp')

  const saved = await store.update({ ai: { baseUrl: 'http://x/v1', apiKey: 'sk-secret' }, interface: { fontSize: 16 } })
  expect(saved.ai.hasApiKey).toBe(true)
  expect(JSON.stringify(saved)).not.toContain('sk-secret')
  expect(readFileSync(file, 'utf8')).not.toContain('sk-secret')

  const reloaded = new SettingsStore(file, fakeSecrets)
  await reloaded.load()
  expect(reloaded.getApiKey()).toBe('sk-secret')
  expect(reloaded.get().interface.fontSize).toBe(16)

  await reloaded.update({ ai: { apiKey: null } })
  expect(reloaded.get().ai.hasApiKey).toBe(false)
})

it('rejects out-of-range font sizes', async () => {
  const store = new SettingsStore(join(dir, 's.json'), fakeSecrets)
  await expect(store.update({ interface: { fontSize: 40 } })).rejects.toThrow(/Font size/)
})

it('saves the theme, rejects unknown themes and falls back to Midnight', async () => {
  const file = join(dir, 'theme.json')
  const store = new SettingsStore(file, fakeSecrets)
  await store.load()
  expect(store.get().interface.theme).toBe('midnight')
  await store.update({ interface: { theme: 'neon' } })
  const reloaded = new SettingsStore(file, fakeSecrets)
  await reloaded.load()
  expect(reloaded.get().interface.theme).toBe('neon')
  // @ts-expect-error checking what happens with a bad value
  await expect(store.update({ interface: { theme: 'pink' } })).rejects.toThrow(/Unknown theme/)

  writeFileSync(file, JSON.stringify({ interface: { theme: 'pink' } }))
  const odd = new SettingsStore(file, fakeSecrets)
  await odd.load()
  expect(odd.get().interface.theme).toBe('midnight')
})

it('remembers visual novel mode and starts in the normal chat layout', async () => {
  const file = join(dir, 'layout.json')
  const store = new SettingsStore(file, fakeSecrets)
  await store.load()
  expect(store.get().interface.chatLayout).toBe('classic')
  await store.update({ interface: { chatLayout: 'novel' } })
  const reloaded = new SettingsStore(file, fakeSecrets)
  await reloaded.load()
  expect(reloaded.get().interface.chatLayout).toBe('novel')
  // @ts-expect-error checking what happens with a bad value
  await expect(store.update({ interface: { chatLayout: 'comic' } })).rejects.toThrow(/Unknown chat layout/)
})

it('has bigger visual novel text by default and checks its ranges', async () => {
  const file = join(dir, 'vn.json')
  const store = new SettingsStore(file, fakeSecrets)
  await store.load()
  expect(store.get().interface.novelTextSize).toBe(130)
  expect(store.get().interface.novelBoxWidth).toBe(70)
  await store.update({ interface: { novelTextSize: 160, novelBoxWidth: 85 } })
  const reloaded = new SettingsStore(file, fakeSecrets)
  await reloaded.load()
  expect(reloaded.get().interface.novelTextSize).toBe(160)
  expect(reloaded.get().interface.novelBoxWidth).toBe(85)
  await expect(store.update({ interface: { novelTextSize: 500 } })).rejects.toThrow(/text size/)
  await expect(store.update({ interface: { novelBoxWidth: 10 } })).rejects.toThrow(/box width/)

  // An older settings file without these values gets the defaults.
  writeFileSync(file, JSON.stringify({ interface: { fontSize: 15 } }))
  const old = new SettingsStore(file, fakeSecrets)
  await old.load()
  expect(old.get().interface.novelTextSize).toBe(130)
})

it('saves the new server types and rejects unknown ones', async () => {
  const file = join(dir, 'server.json')
  const store = new SettingsStore(file, fakeSecrets)
  await store.load()
  await store.update({ ai: { preset: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1:8b' } })
  const reloaded = new SettingsStore(file, fakeSecrets)
  await reloaded.load()
  expect(reloaded.get().ai.preset).toBe('ollama')
  // @ts-expect-error checking what happens with a bad value
  await expect(store.update({ ai: { preset: 'mystery' } })).rejects.toThrow(/Unknown server type/)

  writeFileSync(file, JSON.stringify({ ai: { preset: 'mystery' } }))
  const odd = new SettingsStore(file, fakeSecrets)
  await odd.load()
  expect(odd.get().ai.preset).toBe('openai-compatible')
})
