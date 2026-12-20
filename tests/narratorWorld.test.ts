import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { narratorMigration } from '../src/main/database/migrations/005_narrator'
import { worldLoreMigration } from '../src/main/database/migrations/011_world_lore'
import { narratorGenresMigration } from '../src/main/database/migrations/027_narrator_genres'
import { buildDraftPrompt, fieldsToDraft, parseDraft } from '../src/main/chat/worldLoreDraft'
import { NARRATOR_GENRES, NARRATOR_PRESETS, cleanGenreIds, findPreset } from '../src/shared/narratorPresets'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'
import type { NarratorProfile } from '../src/shared/types'

let root: string
let universes: UniverseManager
let chat: ChatService
let replies: string[]
let lastRequest: CompletionRequest | null

async function fakeStream(req: CompletionRequest): Promise<CompletionResult> {
  lastRequest = req
  const text = replies.shift() ?? 'ok'
  req.onText(text)
  return { text, finishReason: 'stop', stopped: false }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-narrator-'))
  universes = new UniverseManager(join(root, 'Universes'))
  const settings = new SettingsStore(join(root, 'settings.json'), {
    isAvailable: () => false,
    encrypt: (s) => s,
    decrypt: (s) => s
  })
  await settings.update({ ai: { ...settings.get().ai, model: 'test-model' } })
  replies = []
  lastRequest = null
  chat = new ChatService(universes, settings, fakeStream)
  const u = await universes.create({ name: 'Thornfield Kaisen', description: 'Sorcerers fight curses in modern Japan.' })
  await universes.open(u.id)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

const EMPTY: NarratorProfile = {
  presetId: 'classic', genreIds: [], style: '', premise: '', setting: '', tone: '', rules: '', lore: '', defaultOpening: '', useMemories: true
}

describe('ready-made narrators', () => {
  it('starts every new universe with the Classic storyteller', () => {
    expect(chat.repo.getNarrator().presetId).toBe('classic')
  })

  it('has unique presets, each with a name and blurb', () => {
    const ids = NARRATOR_PRESETS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(NARRATOR_PRESETS.length).toBeGreaterThanOrEqual(5)
    expect(NARRATOR_GENRES.length).toBeGreaterThanOrEqual(10)
    const all = [...ids, ...NARRATOR_GENRES.map((g) => g.id)]
    expect(new Set(all).size).toBe(all.length)
    for (const p of [...NARRATOR_PRESETS, ...NARRATOR_GENRES]) expect(p.name && p.blurb).toBeTruthy()
    expect(findPreset('nonsense').id).toBe('classic')
  })

  it('upgrades old universes: their own style text becomes notes on "Your own style"', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE conversations (id TEXT)')
    db.exec(narratorMigration.sql)
    db.exec("UPDATE narrator_profile SET premise = 'Old premise', style = 'Old style'")
    db.exec(worldLoreMigration.sql)
    const row = db.prepare('SELECT * FROM narrator_profile').get() as Record<string, string>
    expect(row.preset_id).toBe('custom')
    expect(row.premise).toBe('Old premise')
    expect(row.style).toBe('Old style')
    expect(row.lore).toBe('')
    db.close()
  })

  it('sends the preset, your notes and World & lore to the narrator on every reply', async () => {
    chat.repo.saveNarrator({
      ...EMPTY,
      presetId: 'literary',
      genreIds: ['horror'],
      style: 'Keep replies short.',
      premise: 'Curses are born from fear.',
      rules: 'Only sorcerers can see curses.',
      lore: 'The King of Curses was sealed long ago.'
    })
    const view = chat.repo.createConversation({ title: '', userName: 'Ayame', userPersona: '', openingScene: '' })
    chat.repo.addMessage(view.id, null, 'user', 'I open the door.', null)
    const userId = chat.repo.getConversation(view.id).messages[0].id
    replies.push('(Narrator)\nSilence.')
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: userId }, () => {})
    const system = lastRequest!.messages[0].content
    expect(system).toContain('World & lore of "Thornfield Kaisen"')
    expect(system).toContain('In short:\nSorcerers fight curses in modern Japan.')
    expect(system).toContain('Overview:\nCurses are born from fear.')
    expect(system).toContain('Rules & powers:\nOnly sorcerers can see curses.')
    expect(system).toContain('Key lore & history:\nThe King of Curses was sealed long ago.')
    expect(system).not.toContain('Setting:\n')
    expect(system).toContain('How to narrate (style: Literary; genre: Horror)')
    expect(system).toContain(findPreset('literary').instructions)
    expect(system).toContain(`Genre & mood: ${NARRATOR_GENRES.find((g) => g.id === 'horror')!.instructions}`)
    expect(system).toContain("The user's own notes (these win if they differ):\nKeep replies short.")
  })

  it('"Your own style" sends only your notes', async () => {
    chat.repo.saveNarrator({ ...EMPTY, presetId: 'custom', style: 'Second person, present tense.' })
    const view = chat.repo.createConversation({ title: '', userName: 'Ayame', userPersona: '', openingScene: '' })
    chat.repo.addMessage(view.id, null, 'user', 'Hi.', null)
    const userId = chat.repo.getConversation(view.id).messages[0].id
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: userId }, () => {})
    const system = lastRequest!.messages[0].content
    expect(system).toContain('How to narrate:\nSecond person, present tense.')
    expect(system).not.toContain(findPreset('classic').instructions)
  })

  it('keeps every field in the history when saved', () => {
    chat.repo.saveNarrator({ ...EMPTY, presetId: 'snappy', genreIds: ['cozy'], setting: 'A seaside town.' })
    const db = universes.requireOpenDatabase()
    const row = db.prepare("SELECT after_json FROM record_history WHERE record_table = 'narrator_profile' ORDER BY id DESC").get() as { after_json: string }
    expect(JSON.parse(row.after_json)).toMatchObject({ presetId: 'snappy', genreIds: ['cozy'], setting: 'A seaside town.' })
    expect(() => chat.repo.saveNarrator({ ...EMPTY, lore: 'x'.repeat(12001) })).toThrow(/Key lore & history can be at most/)
  })
})

describe('writing style + genre & mood', () => {
  it('combines a visual novel with several genres and keeps them in the order picked', async () => {
    const saved = chat.repo.saveNarrator({ ...EMPTY, presetId: 'visual-novel', genreIds: ['romance', 'comedy'] })
    expect(saved).toMatchObject({ presetId: 'visual-novel', genreIds: ['romance', 'comedy'] })
    const view = chat.repo.createConversation({ title: '', userName: 'Ayame', userPersona: '', openingScene: '' })
    chat.repo.addMessage(view.id, null, 'user', 'Hi.', null)
    const userId = chat.repo.getConversation(view.id).messages[0].id
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: userId }, () => {})
    const system = lastRequest!.messages[0].content
    expect(system).toContain('How to narrate (style: Visual novel; genre: Slow-burn romance + Comedy)')
    expect(system).toContain(findPreset('visual-novel').instructions)
    expect(system).toContain('Genre & mood (blend these):\n- Slow-burn romance: ')
    expect(system).toContain('\n- Comedy: ')
  })

  it('drops unknown genres and repeats, and keeps at most three', () => {
    expect(cleanGenreIds(['romance', 'nope', 'romance', 'comedy', 'horror', 'cozy'])).toEqual(['romance', 'comedy', 'horror'])
    expect(cleanGenreIds('dark,cozy')).toEqual(['dark', 'cozy'])
    expect(cleanGenreIds(undefined)).toEqual([])
    expect(chat.repo.saveNarrator({ ...EMPTY, genreIds: ['visual-novel', 'sci-fi'] }).genreIds).toEqual(['sci-fi'])
  })

  it('"Your own style" with a genre sends the genre and your notes, no style text', async () => {
    chat.repo.saveNarrator({ ...EMPTY, presetId: 'custom', genreIds: ['mystery'], style: 'First person.' })
    const view = chat.repo.createConversation({ title: '', userName: 'Ayame', userPersona: '', openingScene: '' })
    chat.repo.addMessage(view.id, null, 'user', 'Hi.', null)
    const userId = chat.repo.getConversation(view.id).messages[0].id
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: userId }, () => {})
    const system = lastRequest!.messages[0].content
    expect(system).toContain('How to narrate (genre: Mystery & noir):\nGenre & mood: ')
    expect(system).toContain("The user's own notes (these win if they differ):\nFirst person.")
    expect(system).not.toContain(findPreset('classic').instructions)
  })

  it('upgrades old universes: a genre-type narrator becomes that genre on Classic storyteller', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE conversations (id TEXT)')
    db.exec(narratorMigration.sql)
    db.exec(worldLoreMigration.sql)
    db.exec("UPDATE narrator_profile SET preset_id = 'romance', style = 'Lots of missions.'")
    db.exec(narratorGenresMigration.sql)
    let row = db.prepare('SELECT * FROM narrator_profile').get() as Record<string, string>
    expect(row).toMatchObject({ preset_id: 'classic', genre_ids: 'romance', style: 'Lots of missions.' })
    db.close()

    const db2 = new DatabaseSync(':memory:')
    db2.exec('CREATE TABLE conversations (id TEXT)')
    db2.exec(narratorMigration.sql)
    db2.exec(worldLoreMigration.sql)
    db2.exec("UPDATE narrator_profile SET preset_id = 'visual-novel'")
    db2.exec(narratorGenresMigration.sql)
    row = db2.prepare('SELECT * FROM narrator_profile').get() as Record<string, string>
    expect(row).toMatchObject({ preset_id: 'visual-novel', genre_ids: '' })
    db2.close()
  })
})

describe('Fill in with AI', () => {
  it('asks only for the empty parts, using what is already known', () => {
    const current = { ...EMPTY, premise: 'Curses are born from fear.' }
    expect(fieldsToDraft(current)).toEqual(['setting', 'tone', 'rules', 'lore'])
    const prompt = buildDraftPrompt({ universeName: 'Thornfield Kaisen', universeDescription: 'Sorcerers.', current, memory: null, memoryBudget: 500 })
    expect(prompt[0].content).toContain('existing book, game, film, anime')
    expect(prompt[0].content).toContain('"lore": "..."')
    expect(prompt[0].content).not.toContain('"premise": "..."')
    expect(prompt[1].content).toContain('Overview (already written):\nCurses are born from fear.')
    // When every part is written, it rewrites them all.
    expect(fieldsToDraft({ ...EMPTY, premise: 'a', setting: 'b', tone: 'c', rules: 'd', lore: 'e' })).toHaveLength(5)
  })

  it('reads answers with thinking, headings as keys and lists', () => {
    const answer = '<think>hmm {not json}</think>```json\n{"Setting": "Tokyo.", "Rules & powers": ["Spirit energy.", "Domains."], "premise": "ignored"}\n```'
    expect(parseDraft(answer, ['setting', 'rules', 'lore'])).toEqual({ setting: 'Tokyo.', rules: '- Spirit energy.\n- Domains.' })
    expect(() => parseDraft('Sorry, I cannot.', ['setting'])).toThrow(/could not be read/)
  })

  it('returns a draft without saving anything', async () => {
    replies.push('{"premise":"A world of curses.","setting":"Modern Japan.","tone":"Dark action.","rules":"Spirit energy.","lore":"Morvane."}')
    const draft = await chat.draftWorldLore(chat.repo.getNarrator())
    expect(draft).toEqual({ premise: 'A world of curses.', setting: 'Modern Japan.', tone: 'Dark action.', rules: 'Spirit energy.', lore: 'Morvane.' })
    expect(lastRequest!.messages[1].content).toContain('Name of the world: Thornfield Kaisen')
    expect(chat.repo.getNarrator().premise).toBe('')
  })
})
