import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { MemoryService } from '../src/main/memory/memoryService'
import { PersonaStore } from '../src/main/personas/personaStore'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let personas: PersonaStore
let chat: ChatService
let memory: MemoryService
let requests: CompletionRequest[]
let answers: string[]

async function fakeAi(req: CompletionRequest): Promise<CompletionResult> {
  requests.push(req)
  const text = answers.shift() ?? '(Narrator)\nThe wind rises.'
  req.onText(text)
  return { text, finishReason: 'stop', stopped: false }
}

const db = () => universes.requireOpenDatabase()

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-personas-'))
  universes = new UniverseManager(join(root, 'Universes'))
  settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  personas = new PersonaStore(join(root, 'personas.json'))
  requests = []
  answers = []
  chat = new ChatService(universes, settings, fakeAi)
  chat.repo.findLibraryPersona = (id) => personas.get(id)
  memory = new MemoryService(universes, settings, () => {}, fakeAi)
  const u = await universes.create({ name: 'Rivers', description: '' })
  await universes.open(u.id)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('persona library', () => {
  it('saves, reloads, edits and deletes personas', async () => {
    const kai = await personas.save({ name: 'Kai', description: 'A wandering cartographer.' })
    await personas.save({ name: 'Ayame', description: '' })
    const reloaded = new PersonaStore(join(root, 'personas.json'))
    await reloaded.load()
    expect(reloaded.list().map((p) => p.name)).toEqual(['Ayame', 'Kai'])
    await reloaded.save({ id: kai.id, name: 'Kai', description: 'An older cartographer.' })
    expect(reloaded.get(kai.id)?.description).toBe('An older cartographer.')
    await expect(reloaded.save({ name: 'kai', description: '' })).rejects.toThrow(/already have a persona/)
    await expect(reloaded.save({ name: '  ', description: '' })).rejects.toThrow(/name/)
    await reloaded.delete(kai.id)
    expect(reloaded.list().map((p) => p.name)).toEqual(['Ayame'])
  })
})

describe('personas in a universe', () => {
  it('copies a library persona into the universe when a story starts', async () => {
    const kai = await personas.save({ name: 'Kai', description: 'A wandering cartographer.' })
    const view = chat.repo.createConversation({
      title: 'Map',
      persona: { libraryId: kai.id },
      userName: 'Kai',
      userPersona: 'A wandering cartographer.',
      openingScene: ''
    })
    expect(view.userName).toBe('Kai')
    expect(view.userPersona).toBe('A wandering cartographer.')
    expect(view.personaId).not.toBeNull()
    const row = db().prepare('SELECT * FROM characters WHERE id = ?').get(view.personaId!) as Record<string, unknown>
    expect(row.is_persona).toBe(1)
    expect(row.persona_library_id).toBe(kai.id)

    // A second story reuses the same copy instead of making another.
    const second = chat.repo.createConversation({ title: '', persona: { libraryId: kai.id }, userName: 'Kai', userPersona: 'A wandering cartographer.', openingScene: '' })
    expect(second.personaId).toBe(view.personaId)
    expect(db().prepare('SELECT COUNT(*) AS n FROM characters WHERE is_persona = 1').get()).toEqual({ n: 1 })

    const choices = chat.repo.listPersonaChoices(personas.list())
    expect(choices).toEqual([
      { worldId: view.personaId, libraryId: kai.id, name: 'Kai', description: 'A wandering cartographer.', removed: false, portraitUrl: null }
    ])
  })

  it('keeps edits to the copy in this universe only', async () => {
    const kai = await personas.save({ name: 'Kai', description: 'Two good arms.' })
    const view = chat.repo.createConversation({ title: '', persona: { libraryId: kai.id }, userName: 'Kai', userPersona: 'Two good arms.', openingScene: '' })
    chat.repo.updateWorldPersona(view.personaId!, 'Kai', 'Lost an arm at the river crossing.')
    expect(chat.repo.getConversation(view.id).userPersona).toBe('Lost an arm at the river crossing.')
    expect(personas.get(kai.id)?.description).toBe('Two good arms.')
    const history = db()
      .prepare("SELECT change_type FROM record_history WHERE record_table = 'characters' AND record_id = ? ORDER BY rowid")
      .all(view.personaId!) as Array<{ change_type: string }>
    expect(history.map((h) => h.change_type)).toEqual(['create', 'update'])

    // Another universe gets a fresh copy from the library.
    universes.close()
    const other = await universes.create({ name: 'Deserts', description: '' })
    await universes.open(other.id)
    const there = chat.repo.createConversation({ title: '', persona: { libraryId: kai.id }, userName: 'Kai', userPersona: 'Two good arms.', openingScene: '' })
    expect(there.userPersona).toBe('Two good arms.')
  })

  it('takes over a world character with the same name instead of adding a second one', async () => {
    const original = JSON.stringify({ original: true })
    db()
      .prepare(`INSERT INTO characters (id, name, aliases, summary, details) VALUES ('liesel', 'Liesel Hartwell', '["Liesel","Haru"]', ?, ?)`)
      .run('Role: first-year sorcerer. '.repeat(200).trim(), original) // a long lorebook entry, over 4,000 characters
    db().prepare("INSERT INTO characters (id, name, summary, details) VALUES ('nell', 'Nell Brightwater', 'Role: her bodyguard.', ?)").run(original)
    const liesel = await personas.save({ name: 'Liesel Hartwell', description: 'My card text.' })

    // The picker offers the world character's own details.
    const choice = chat.repo.listPersonaChoices(personas.list()).find((c) => c.libraryId === liesel.id)!
    expect(choice).toMatchObject({ worldId: null, linksTo: 'Liesel Hartwell', name: 'Liesel Hartwell' })
    expect(choice.description.startsWith('Role: first-year sorcerer.')).toBe(true)

    const view = chat.repo.createConversation({
      title: '',
      persona: { libraryId: liesel.id },
      userName: choice.name,
      userPersona: choice.description,
      openingScene: 'Tokyo Thornfield High, morning.'
    })
    expect(view.personaId).toBe('liesel')
    const rows = db().prepare("SELECT id, is_persona, persona_library_id FROM characters WHERE name LIKE 'Liesel%'").all()
    expect(rows).toEqual([{ id: 'liesel', is_persona: 1, persona_library_id: liesel.id }])
    const history = db()
      .prepare("SELECT change_type FROM record_history WHERE record_table = 'characters' AND record_id = 'liesel'")
      .all() as Array<{ change_type: string }>
    expect(history.map((h) => h.change_type)).toEqual(['update'])
    // Next time she is simply the copy in this world.
    expect(chat.repo.listPersonaChoices(personas.list()).find((c) => c.libraryId === liesel.id)?.worldId).toBe('liesel')

    // The narrator gets her once, as the player: not in the OC list, not as a memory.
    const first = chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'I wave at Nell.', null)
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: first }, () => {})
    const system = requests[0].messages[0].content
    expect(system).toContain('The only exception is Liesel Hartwell')
    expect(system).toContain('Liesel Hartwell (played by the user)')
    expect(system).toContain('- Nell Brightwater')
    expect(system).not.toContain('- Liesel Hartwell')
    expect(system).not.toContain('[Character] Liesel Hartwell')
    expect(system).toContain('[Character] Nell Brightwater')
  })

  it('a persona named after a world character by another name takes them over too', async () => {
    db().prepare(`INSERT INTO characters (id, name, aliases, summary) VALUES ('k', 'Liesel Hartwell', '["Liesel"]', 'Lorebook text.')`).run()
    const p = await personas.save({ name: 'Liesel', description: '' })
    const choice = chat.repo.listPersonaChoices(personas.list())[0]
    expect(choice.linksTo).toBe('Liesel Hartwell')
    const view = chat.repo.createConversation({ title: '', persona: { libraryId: p.id }, userName: choice.name, userPersona: choice.description, openingScene: '' })
    expect(view.personaId).toBe('k')
    expect(view.userName).toBe('Liesel Hartwell')
  })

  it('can play a world character straight from Play as, and give them back', async () => {
    db().prepare("INSERT INTO characters (id, name, summary) VALUES ('mira', 'Mira', 'Ferry captain.')").run()
    db().prepare("INSERT INTO characters (id, name, summary) VALUES ('teo', 'Teodor', 'Old smith.')").run()
    const choices = chat.repo.listCharacterChoices(personas.list())
    expect(choices.map((c) => [c.name, c.characterId])).toEqual([
      ['Mira', 'mira'],
      ['Teodor', 'teo']
    ])
    const mira = choices[0]
    const view = chat.repo.createConversation({ title: 'Ferry', persona: { characterId: 'mira' }, userName: mira.name, userPersona: mira.description, openingScene: 'Dawn.' })
    expect(view.personaId).toBe('mira')
    expect(view.userName).toBe('Mira')
    // Now she is yours: no longer offered as a world character, listed as a persona here.
    expect(chat.repo.listCharacterChoices(personas.list()).map((c) => c.name)).toEqual(['Teodor'])
    expect(chat.repo.listWorldPersonas(personas.list())).toMatchObject([{ worldId: 'mira', libraryId: null, name: 'Mira' }])

    // Giving her back is refused while a story still plays her.
    expect(() => chat.repo.releasePersona('mira')).toThrow(/You play Mira in a story here \("Ferry"\)/)
    chat.repo.updatePlayer(view.id, { persona: { characterId: 'teo' }, userName: 'Teodor', userPersona: 'Old smith.' })
    chat.repo.releasePersona('mira')
    expect(db().prepare("SELECT is_persona, persona_library_id FROM characters WHERE id = 'mira'").get()).toEqual({ is_persona: 0, persona_library_id: null })
    expect(chat.repo.listCharacterChoices(personas.list()).map((c) => c.name)).toEqual(['Mira'])
  })

  it('still refuses when the name could mean more than one world character', async () => {
    db().prepare(`INSERT INTO characters (id, name, aliases, summary) VALUES ('a', 'Kai Mori', '["Kai"]', '')`).run()
    db().prepare(`INSERT INTO characters (id, name, aliases, summary) VALUES ('b', 'Kai Sato', '["Kai"]', '')`).run()
    const kai = await personas.save({ name: 'Kai', description: '' })
    expect(chat.repo.listPersonaChoices(personas.list())[0].linksTo).toBeUndefined()
    expect(() =>
      chat.repo.createConversation({ title: '', persona: { libraryId: kai.id }, userName: 'Kai', userPersona: '', openingScene: '' })
    ).toThrow(/already lives in this universe/)
  })

  it('switching persona keeps who wrote earlier messages', async () => {
    const kai = await personas.save({ name: 'Kai', description: 'Cartographer.' })
    const ayame = await personas.save({ name: 'Ayame', description: 'Thief.' })
    const view = chat.repo.createConversation({ title: '', persona: { libraryId: kai.id }, userName: 'Kai', userPersona: 'Cartographer.', openingScene: 'The ferry waits.' })
    const first = chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'I unroll my map.', null)
    const reply = chat.repo.addMessage(view.id, first, 'assistant', '(Narrator)\nThe map flutters.', null)

    const switched = chat.repo.updatePlayer(view.id, { persona: { libraryId: ayame.id }, userName: 'Ayame', userPersona: 'Thief.' })
    expect(switched.userName).toBe('Ayame')
    const second = chat.repo.addMessage(view.id, reply, 'user', 'I pick his pocket.', null)
    const after = chat.repo.getConversation(view.id)
    expect(after.messages.filter((m) => m.role === 'user').map((m) => m.speakerName)).toEqual(['Kai', 'Ayame'])

    // An edited copy of Kai's message is still Kai's.
    const editedId = chat.repo.editMessage(view.id, first, 'I unroll my old map.')
    const edited = db().prepare('SELECT persona_character_id FROM messages WHERE id = ?').get(editedId) as { persona_character_id: string }
    expect(edited.persona_character_id).toBe(view.personaId)

    // Who wrote a message can never be changed.
    expect(() => db().prepare('UPDATE messages SET persona_character_id = NULL WHERE id = ?').run(first)).toThrow(/cannot be changed/)

    // The narrator is told which earlier lines were Kai's.
    const history = chat.repo.historyUpTo(view.id, second)
    expect(history.filter((h) => h.role === 'user').map((h) => h.speaker)).toEqual(['Kai', 'Ayame'])

    // The change is kept in the history.
    const log = db()
      .prepare("SELECT before_json, after_json FROM record_history WHERE record_table = 'conversations' AND record_id = ?")
      .get(view.id) as { before_json: string; after_json: string }
    expect(JSON.parse(log.before_json).userName).toBe('Kai')
    expect(JSON.parse(log.after_json).userName).toBe('Ayame')
  })

  it('switching back to a name just for this chat still works', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const view = chat.repo.createConversation({ title: '', userName: 'Sage', userPersona: '', openingScene: 'Hi.' })
    const m1 = chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'Hello.', null)
    chat.repo.updatePlayer(view.id, { persona: { libraryId: kai.id }, userName: 'Kai', userPersona: '' })
    chat.repo.addMessage(view.id, m1, 'user', 'Again.', null)
    const v = chat.repo.updatePlayer(view.id, { persona: null, userName: 'Sage', userPersona: 'Me.' })
    expect(v.personaId).toBeNull()
    expect(v.userName).toBe('Sage')
    expect(v.messages.filter((m) => m.role === 'user').map((m) => m.speakerName)).toEqual(['Sage', 'Kai'])
  })

  it('labels earlier persona lines for the narrator', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const ayame = await personas.save({ name: 'Ayame', description: '' })
    const view = chat.repo.createConversation({ title: '', persona: { libraryId: kai.id }, userName: 'Kai', userPersona: '', openingScene: 'Dusk.' })
    const m1 = chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'I wave.', null)
    chat.repo.updatePlayer(view.id, { persona: { libraryId: ayame.id }, userName: 'Ayame', userPersona: '' })
    const m2 = chat.repo.addMessage(view.id, m1, 'user', 'I hide.', null)
    await chat.generate({ requestId: 'r', conversationId: view.id, parentId: m2 }, () => {})
    const sent = requests[0].messages
    expect(sent.find((m) => m.content.includes('I wave.'))?.content).toBe('(Kai)\nI wave.')
    expect(sent.find((m) => m.content.includes('I hide.'))?.content).toBe('I hide.')
    expect(sent[0].content).toContain('The only exception is Ayame')
  })
})

describe('memory scans and personas', () => {
  it('never suggests your persona as a new character, but keeps other facts about you', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const view = chat.repo.createConversation({ title: '', persona: { libraryId: kai.id }, userName: 'Kai', userPersona: '', openingScene: 'Mira steers the ferry.' })
    chat.repo.addMessage(view.id, view.messages[0].id, 'user', 'I am Kai, and Mira is my sister.', null)
    answers.push(
      JSON.stringify({
        facts: [
          { type: 'character', name: 'Kai', aliases: [], summary: 'The player.', message: 2, quote: 'I am Kai' },
          { type: 'character', name: 'Mira', aliases: [], summary: 'Ferry captain.', message: 1, quote: 'Mira steers the ferry' },
          { type: 'relationship', from: 'Mira', relation: 'sister of', to: 'Kai', description: '', message: 2, quote: 'Mira is my sister' }
        ]
      })
    )
    const result = await memory.scan(view.id)
    expect(result.proposalsCreated).toBe(2)
    expect(result.dropped).toBe(1)
    const prompt = requests[0].messages[1].content
    expect(prompt).toContain('PLAYER CHARACTERS (played by the user, not by the AI): Kai')
    const kinds = memory.repo.listProposals().map((p) => p.kind).sort()
    expect(kinds).toEqual(['character', 'relationship'])

    // The relationship can be approved because Kai is already a character here.
    memory.repo.approve(memory.repo.listProposals().find((p) => p.kind === 'character')!.id)
    memory.repo.approve(memory.repo.listProposals().find((p) => p.kind === 'relationship')!.id)
    const world = memory.repo.worldMemory()
    expect(world.relationships[0].title).toBe('Mira → sister of → Kai')
    expect(world.characters.find((c) => c.title === 'Kai')?.isPersona).toBe(true)
  })
})
