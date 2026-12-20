import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { PersonaStore } from '../src/main/personas/personaStore'
import { LibraryImageStore } from '../src/main/images/libraryImages'
import { WorldImageRepository } from '../src/main/images/worldImages'
import { ImageService } from '../src/main/images/imageService'
import { checkImage, detectImage } from '../src/main/images/imageFiles'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9])
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0])
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])

let root: string
let universes: UniverseManager
let personas: PersonaStore
let library: LibraryImageStore
let world: WorldImageRepository
let images: ImageService
let chat: ChatService

async function fakeAi(req: CompletionRequest): Promise<CompletionResult> {
  req.onText('(Narrator)\nHi.')
  return { text: '(Narrator)\nHi.', finishReason: 'stop', stopped: false }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-images-'))
  universes = new UniverseManager(join(root, 'Universes'))
  const settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  personas = new PersonaStore(join(root, 'personas.json'))
  library = new LibraryImageStore(join(root, 'Images'))
  world = new WorldImageRepository({
    getDb: () => universes.requireOpenDatabase(),
    getUniverseId: () => universes.openUniverseId ?? '',
    getFolder: () => universes.requireOpenFolder()
  })
  images = new ImageService(personas, library, world, () => universes.openUniverseId !== null)
  chat = new ChatService(universes, settings, fakeAi)
  chat.repo.findLibraryPersona = (id) => personas.get(id)
  chat.repo.portraitFor = (id) => world.portraitUrl(id)
  chat.repo.onPersonaCopied = (characterId, libraryId) => images.copyLibraryToWorld(characterId, libraryId)
  const u = await universes.create({ name: 'Rivers', description: '' })
  await universes.open(u.id)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

const lib = (id: string) => ({ where: 'library' as const, id })
const wld = (id: string) => ({ where: 'world' as const, id })

describe('checking pictures', () => {
  it('recognises the supported formats by their first bytes', () => {
    expect(detectImage(PNG)?.ext).toBe('png')
    expect(detectImage(JPG)?.ext).toBe('jpg')
    expect(detectImage(GIF)?.ext).toBe('gif')
    expect(detectImage(WEBP)?.ext).toBe('webp')
    expect(detectImage(new TextEncoder().encode('MZ not a picture'))).toBeNull()
  })

  it('refuses renamed files, empty files and files over 20 MB', () => {
    expect(() => checkImage('virus.png', new TextEncoder().encode('MZ...'))).toThrow(/isn't a PNG/)
    expect(() => checkImage('empty.png', new Uint8Array())).toThrow(/empty/)
    const big = new Uint8Array(20 * 1024 * 1024 + 1)
    big.set(PNG)
    expect(() => checkImage('big.png', big)).toThrow(/20 MB/)
  })
})

describe('library persona pictures', () => {
  it('adds pictures, makes the first the portrait, and survives a reload', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const g = await images.add(lib(kai.id), [
      { name: 'C:\\Users\\me\\kai.png', data: PNG },
      { name: 'kai2.jpg', data: JPG }
    ])
    expect(g.images).toHaveLength(2)
    expect(g.images[0].fileName).toBe('kai.png')
    expect(g.portraitId).toBe(g.images[0].id)
    expect(g.images[0].url).toBe(`wk-image://library/${g.images[0].id}`)
    expect(images.withPortrait(personas.get(kai.id)!).portraitUrl).toBe(g.images[0].url)

    const again = new LibraryImageStore(join(root, 'Images'))
    await again.load()
    expect(again.list(kai.id)).toHaveLength(2)
    expect(existsSync(again.filePath(g.images[1].id)!)).toBe(true)
  })

  it('adds nothing if one of the files is not a picture', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    await expect(
      images.add(lib(kai.id), [
        { name: 'ok.png', data: PNG },
        { name: 'bad.png', data: new Uint8Array([1, 2, 3]) }
      ])
    ).rejects.toThrow(/bad.png/)
    expect(images.gallery(lib(kai.id)).images).toHaveLength(0)
  })

  it('moves a deleted picture to Recently deleted and the next picture becomes the portrait', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const g = await images.add(lib(kai.id), [
      { name: 'a.png', data: PNG },
      { name: 'b.png', data: PNG }
    ])
    const [a, b] = g.images
    let after = await images.delete(lib(kai.id), a.id)
    expect(after.images.map((i) => i.id)).toEqual([b.id])
    expect(after.portraitId).toBe(b.id)
    expect(images.listDeleted().images.map((i) => i.image.id)).toEqual([a.id])

    after = await images.restore(lib(kai.id), a.id)
    expect(after.images).toHaveLength(2)
    expect(after.portraitId).toBe(b.id)

    await images.delete(lib(kai.id), a.id)
    const file = library.filePath(a.id)!
    await images.purge(lib(kai.id), a.id)
    expect(existsSync(file)).toBe(false)
    expect(images.listDeleted().images).toHaveLength(0)
  })

  it('only deletes forever what is already in Recently deleted', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const g = await images.add(lib(kai.id), [{ name: 'a.png', data: PNG }])
    await expect(images.purge(lib(kai.id), g.images[0].id)).rejects.toThrow(/Recently deleted/)
  })

  it('a deleted persona waits in Recently deleted with its pictures, and can be restored or deleted forever', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const g = await images.add(lib(kai.id), [{ name: 'a.png', data: PNG }])
    await personas.delete(kai.id)
    expect(personas.list()).toHaveLength(0)
    const deleted = images.listDeleted()
    expect(deleted.personas.map((p) => p.name)).toEqual(['Kai'])
    expect(deleted.personas[0].portraitUrl).toBe(g.images[0].url)

    // A new persona may take the name meanwhile; then restoring asks you to rename it first.
    const other = await personas.save({ name: 'Kai', description: 'another' })
    await expect(personas.restore(kai.id)).rejects.toThrow(/Rename it first/)
    await personas.save({ id: other.id, name: 'Kai Two', description: '' })
    await personas.restore(kai.id)
    expect(images.gallery(lib(kai.id)).portraitId).toBe(g.images[0].id)

    await personas.delete(kai.id)
    const file = library.filePath(g.images[0].id)!
    await images.purgePersona(kai.id)
    expect(existsSync(file)).toBe(false)
    expect(personas.getAny(kai.id)).toBeNull()
  })
})

describe('pictures in a universe', () => {
  it('copies a persona and its pictures into the universe folder the first time it is played', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const g = await images.add(lib(kai.id), [
      { name: 'a.png', data: PNG },
      { name: 'b.gif', data: GIF }
    ])
    await images.setPortrait(lib(kai.id), g.images[1].id)
    const view = chat.repo.createConversation({
      title: 'Map',
      persona: { libraryId: personas.get(kai.id)!.id },
      userName: 'Kai',
      userPersona: '',
      openingScene: ''
    })
    const copy = images.gallery(wld(view.personaId!))
    expect(copy.images.map((i) => i.fileName)).toEqual(['a.png', 'b.gif'])
    // The library portrait choice comes along.
    expect(copy.portraitId).toBe(copy.images[1].id)
    const universeId = universes.openUniverseId!
    expect(copy.images[0].url).toBe(`wk-image://world/${universeId}/${copy.images[0].id}`)
    expect(view.personaPortrait).toBe(copy.images[1].url)
    expect(readdirSync(join(universes.requireOpenFolder(), 'images'))).toHaveLength(2)

    // Your messages carry the portrait of whoever wrote them.
    const after = chat.repo.addMessage(view.id, view.messages.at(-1)?.id ?? null, 'user', 'Hello', null)
    void after
    const conv = chat.repo.getConversation(view.id)
    expect(conv.messages.at(-1)?.speakerPortrait).toBe(copy.images[1].url)

    // Pickers show it too.
    const choice = chat.repo.listPersonaChoices(personas.list().map((p) => images.withPortrait(p)))[0]
    expect(choice.portraitUrl).toBe(copy.images[1].url)
  })

  it('changes in a universe stay there, and new library pictures can be copied in later', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    await images.add(lib(kai.id), [{ name: 'a.png', data: PNG }])
    const id = chat.repo.usePersona({ libraryId: kai.id })
    const copy = images.gallery(wld(id))
    await images.delete(wld(id), copy.images[0].id)
    expect(images.gallery(lib(kai.id)).images).toHaveLength(1)
    expect(images.gallery(wld(id)).portraitId).toBeNull()

    await images.add(lib(kai.id), [{ name: 'new.webp', data: WEBP }])
    // The deleted copy of a.png is not brought back; only the new picture comes in.
    expect(images.copyLibraryToWorld(id, kai.id)).toBe(1)
    expect(images.copyLibraryToWorld(id, kai.id)).toBe(0)
    const now = images.gallery(wld(id))
    expect(now.images.map((i) => i.fileName)).toEqual(['new.webp'])
    expect(now.portraitId).toBe(now.images[0].id)
  })

  it('keeps the old portrait in the character history and lists deleted world pictures', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const id = chat.repo.usePersona({ libraryId: kai.id })
    const g = await images.add(wld(id), [
      { name: 'a.png', data: PNG },
      { name: 'b.png', data: PNG }
    ])
    await images.setPortrait(wld(id), g.images[1].id)
    const history = universes
      .requireOpenDatabase()
      .prepare("SELECT before_json FROM record_history WHERE record_table = 'characters' AND record_id = ? AND change_type = 'update'")
      .all(id) as Array<{ before_json: string }>
    expect(history.some((h) => JSON.parse(h.before_json).portrait_image_id === g.images[0].id)).toBe(true)

    await images.delete(wld(id), g.images[0].id)
    const deleted = images.listDeleted().images
    expect(deleted).toHaveLength(1)
    expect(deleted[0].owner).toEqual(wld(id))
    expect(deleted[0].ownerName).toBe('Kai')
    const file = world.filePath(g.images[0].id)!
    await images.purge(wld(id), g.images[0].id)
    expect(existsSync(file)).toBe(false)
  })

  it('never serves a picture from another universe', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const id = chat.repo.usePersona({ libraryId: kai.id })
    const g = await images.add(wld(id), [{ name: 'a.png', data: PNG }])
    const other = await universes.create({ name: 'Other', description: '' })
    await universes.open(other.id)
    expect(world.filePath(g.images[0].id)).toBeNull()
  })
})

describe('pictures of world characters', () => {
  function addCharacter(name: string, aliases: string[] = []): string {
    const id = crypto.randomUUID()
    universes
      .requireOpenDatabase()
      .prepare('INSERT INTO characters (id, name, aliases, summary) VALUES (?, ?, ?, ?)')
      .run(id, name, JSON.stringify(aliases), '')
    return id
  }

  it('gives a world character a gallery and portrait in the universe folder', async () => {
    const mira = addCharacter('Mira Vale', ['the Lantern Witch'])
    const g = await images.add(wld(mira), [
      { name: 'mira.png', data: PNG },
      { name: 'mira-2.jpg', data: JPG }
    ])
    expect(g.portraitId).toBe(g.images[0].id)
    expect(readdirSync(join(universes.requireOpenFolder(), 'images'))).toHaveLength(2)

    // Chats get the portrait with every name she goes by.
    expect(images.worldPortraits()).toEqual([
      { characterId: mira, name: 'Mira Vale', aliases: ['the Lantern Witch'], portraitUrl: g.images[0].url, isPersona: false, expressions: [] }
    ])
    // World memory shows it on her card.
    const view = images.withCharacterPortraits(
      { characters: [{ id: mira, kind: 'character', title: 'Mira Vale', subtitle: '', body: '', notes: [], sources: [], createdAt: '' }] } as never
    )
    expect(view.characters[0].portraitUrl).toBe(g.images[0].url)
  })

  it('leaves out characters without a portrait, removed characters and deleted portraits', async () => {
    addCharacter('No Picture')
    const removed = addCharacter('Gone')
    await images.add(wld(removed), [{ name: 'g.png', data: PNG }])
    universes.requireOpenDatabase().prepare(`UPDATE characters SET archived_at = 'now' WHERE id = ?`).run(removed)
    const solo = addCharacter('Solo')
    const g = await images.add(wld(solo), [{ name: 's.png', data: PNG }])
    expect(images.worldPortraits().map((p) => p.name)).toEqual(['Solo'])

    await images.delete(wld(solo), g.images[0].id)
    expect(images.worldPortraits()).toEqual([])
    expect(images.worldDeleted().map((d) => d.characterName)).toEqual(['Solo'])
    await images.restore(wld(solo), g.images[0].id)
    expect(images.worldPortraits().map((p) => p.name)).toEqual(['Solo'])
    expect(images.worldDeleted()).toEqual([])
  })

  it('tags pictures with expressions and gives chats the tagged ones', async () => {
    const mira = addCharacter('Mira Vale')
    const g = await images.add(wld(mira), [
      { name: 'mira.png', data: PNG },
      { name: 'mira-angry.png', data: PNG },
      { name: 'mira-happy.png', data: PNG }
    ])
    const [portrait, angry, happy] = g.images
    let tagged = await images.setExpression(wld(mira), angry.id, '  Angry! ')
    expect(tagged.images[1]).toMatchObject({ kind: 'expression', label: 'angry' })
    await images.setExpression(wld(mira), happy.id, 'battle-ready')
    expect(images.worldPortraits()[0].expressions).toEqual([
      { label: 'angry', url: angry.url },
      { label: 'battle-ready', url: happy.url }
    ])
    // An empty tag makes it a plain picture again; deleted pictures are left out.
    tagged = await images.setExpression(wld(mira), happy.id, '')
    expect(tagged.images[2]).toMatchObject({ kind: 'gallery', label: '' })
    await images.delete(wld(mira), angry.id)
    expect(images.worldPortraits()[0].expressions).toEqual([])
    expect(images.worldPortraits()[0].portraitUrl).toBe(portrait.url)
    await expect(images.setExpression(wld(mira), angry.id, 'sad')).rejects.toThrow(/Recently deleted/)
  })

  it('tags library pictures, and the tags come along into a universe', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    const g = await images.add(lib(kai.id), [
      { name: 'kai.png', data: PNG },
      { name: 'kai-smug.png', data: PNG }
    ])
    const after = await images.setExpression(lib(kai.id), g.images[1].id, 'smug')
    expect(after.images[1]).toMatchObject({ kind: 'expression', label: 'smug' })
    const kaiHere = addCharacter('Kai')
    expect(images.copyLibraryToWorld(kaiHere, kai.id)).toBe(2)
    expect(images.worldPortraits().find((p) => p.name === 'Kai')?.expressions.map((e) => e.label)).toEqual(['smug'])
  })
})

describe('LoRAs per character', () => {
  it('saves a persona LoRA, keeps it after a reload, and copies it into a universe', async () => {
    const kai = await personas.save({ name: 'Kai', description: '' })
    await images.add(lib(kai.id), [{ name: 'a.png', data: PNG }])
    const g = await images.setLora(lib(kai.id), { name: 'kai_v2.safetensors', strength: 0.7, trigger: 'kai_oc' })
    expect(g.lora).toEqual({ name: 'kai_v2.safetensors', strength: 0.7, trigger: 'kai_oc' })
    const again = new LibraryImageStore(join(root, 'Images'))
    await again.load()
    expect(again.getLora(kai.id)?.name).toBe('kai_v2.safetensors')

    const view = chat.repo.createConversation({ title: 'Map', persona: { libraryId: kai.id }, userName: 'Kai', userPersona: '', openingScene: '' })
    expect(images.gallery(wld(view.personaId!)).lora?.trigger).toBe('kai_oc')
    // Changing the copy leaves the library persona alone.
    await images.setLora(wld(view.personaId!), null)
    expect(images.lora(wld(view.personaId!))).toBeNull()
    expect(images.lora(lib(kai.id))?.strength).toBe(0.7)
  })

  it('shows a world character LoRA with their portrait', async () => {
    const id = crypto.randomUUID()
    universes.requireOpenDatabase().prepare('INSERT INTO characters (id, name, aliases, summary) VALUES (?, ?, ?, ?)').run(id, 'Mira', '[]', '')
    await images.add(wld(id), [{ name: 'm.png', data: PNG }])
    await images.setLora(wld(id), { name: 'mira', strength: 1, trigger: '' })
    await images.setLora(wld(id), { name: 'mira2', strength: 0.9, trigger: 'mira_vale' })
    expect(world.portraits().find((p) => p.characterId === id)?.lora).toEqual({ name: 'mira2', strength: 0.9, trigger: 'mira_vale' })
  })
})
