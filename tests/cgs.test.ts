import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { CgRepository } from '../src/main/images/cgs'
import { buildCgPrompt, charactersInScene, parseCgAnswer, sceneFromChat } from '../src/main/novelai/cgPrompt'
import type { ConversationView, MessageView, NewCg } from '../src/shared/types'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

let root: string
let universes: UniverseManager
let cgs: CgRepository

const db = () => universes.requireOpenDatabase()
const imagesFolder = () => join(universes.requireOpenFolder(), 'images')
function addChat(id: string, title = 'River story') {
  db().prepare("INSERT INTO conversations (id, title, mode, user_name) VALUES (?, ?, 'narrator', 'Sage')").run(id, title)
}
const newCg = (over: Partial<NewCg> = {}): NewCg => ({
  data: PNG,
  description: 'Mira pulls me out of the river.',
  prompt: '1girl, river, dawn',
  conversationId: 'chat',
  messageId: 'm1',
  width: 1216,
  height: 832,
  seed: 42,
  ...over
})

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-cgs-'))
  universes = new UniverseManager(join(root, 'Universes'))
  cgs = new CgRepository({
    getDb: () => universes.requireOpenDatabase(),
    getUniverseId: () => universes.openUniverseId ?? '',
    getFolder: () => universes.requireOpenFolder()
  })
  const u = await universes.create({ name: 'Rivers', description: '' })
  await universes.open(u.id)
  addChat('chat')
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('CG gallery', () => {
  it('saves a CG in the universe folder and shows it in its chat', async () => {
    const cg = await cgs.add(newCg())
    expect(cg.url).toBe(`wk-image://world/${universes.openUniverseId}/${cg.id}`)
    expect(cg.conversationTitle).toBe('River story')
    expect(cg.description).toBe('Mira pulls me out of the river.')
    expect(readdirSync(imagesFolder())).toEqual([`${cg.id}.png`])
    expect(cgs.filePath(cg.id)).toBe(join(imagesFolder(), `${cg.id}.png`))
    expect(cgs.shown('chat')?.id).toBe(cg.id)
    expect(cgs.gallery().cgs.map((c) => c.id)).toEqual([cg.id])
  })

  it('refuses a file that is not a picture', async () => {
    await expect(cgs.add(newCg({ data: new Uint8Array([1, 2, 3]) }))).rejects.toThrow()
    expect(cgs.gallery().cgs).toHaveLength(0)
  })

  it('lists newest first, and dismissing leaves the CG in the gallery', async () => {
    const a = await cgs.add(newCg({ description: 'first' }))
    const b = await cgs.add(newCg({ description: 'second' }))
    expect(cgs.gallery().cgs.map((c) => c.id)).toEqual([b.id, a.id])
    expect(cgs.setShown('chat', null)).toBeNull()
    expect(cgs.shown('chat')).toBeNull()
    expect(cgs.gallery().cgs).toHaveLength(2)
    expect(cgs.setShown('chat', a.id)?.id).toBe(a.id)
  })

  it('edits the description', async () => {
    const cg = await cgs.add(newCg())
    expect(cgs.setDescription(cg.id, '  At dawn, by the river.  ').description).toBe('At dawn, by the river.')
  })

  it('moves deleted CGs to Recently deleted, restores them and deletes forever', async () => {
    const cg = await cgs.add(newCg())
    let view = cgs.delete(cg.id)
    expect(view.cgs).toHaveLength(0)
    expect(view.deleted.map((c) => c.id)).toEqual([cg.id])
    expect(cgs.shown('chat')).toBeNull()
    expect(() => cgs.setShown('chat', cg.id)).toThrow(/Recently deleted/)
    view = cgs.restore(cg.id)
    expect(view.cgs).toHaveLength(1)
    expect(() => cgs.purge(cg.id)).toThrow(/not in Recently deleted/)
    cgs.delete(cg.id)
    view = cgs.purge(cg.id)
    expect(view.deleted).toHaveLength(0)
    expect(existsSync(join(imagesFolder(), `${cg.id}.png`))).toBe(false)
  })

  it('keeps a CG when its chat is gone', async () => {
    const cg = await cgs.add(newCg({ conversationId: 'no-such-chat' }))
    expect(cg.conversationId).toBeNull()
    expect(cg.messageId).toBeNull()
  })
})

describe('CG prompt', () => {
  const characters = [
    { name: 'Mira Vale', aliases: ['the Lantern Witch'], summary: 'Silver hair, green eyes, grey cloak.' },
    { name: 'Tomas', aliases: [], summary: 'Tall, red beard.' },
    { name: 'Sage', aliases: [], summary: 'The player persona copy.' },
    { name: 'Absent One', aliases: [], summary: '' }
  ]

  it('finds characters named in the scene, most recently named first, without you', () => {
    const found = charactersInScene('(Tomas) "Hold on!"\n\nMira grabs Sage by the arm.', characters, 'Sage')
    expect(found.map((c) => c.name)).toEqual(['Mira Vale', 'Tomas'])
    expect(charactersInScene('The Lantern Witch smiles.', characters, 'Sage').map((c) => c.name)).toEqual(['Mira Vale'])
  })

  it('gathers the newest messages and who is in them', () => {
    const msg = (id: string, role: 'user' | 'assistant', content: string): MessageView => ({
      id,
      parentId: null,
      role,
      content,
      createdAt: '',
      revisionOfId: null,
      siblingIndex: 1,
      siblingCount: 1,
      siblingIds: [id],
      generation: null,
      speakerName: role === 'user' ? 'Sage' : null,
      speakerPortrait: null
    })
    const chat = {
      id: 'c',
      title: 't',
      mode: 'narrator',
      userName: 'Sage',
      userPersona: 'Short black hair, red scarf.',
      personaId: null,
      personaPortrait: null,
      character: null,
      messages: [msg('1', 'user', 'I jump into the river.'), msg('2', 'assistant', '(Mira) "You fool!" She dives after you.')]
    } as ConversationView
    const scene = sceneFromChat(chat, characters)
    expect(scene.lines[0]).toBe('Sage: I jump into the river.')
    expect(scene.characters.map((c) => c.name)).toEqual(['Mira Vale'])
    expect(scene.player.description).toContain('red scarf')
    const prompt = buildCgPrompt(scene, '')
    expect(prompt[1].content).toContain('Mira Vale: Silver hair')
    expect(prompt[1].content).toContain('newest moment')
    expect(buildCgPrompt(scene, 'Mira hugs me')[1].content).toContain('Make the CG of this moment: Mira hugs me')
  })

  it('reads the AI answer, with or without labels', () => {
    expect(
      parseCgAnswer('<think>hmm</think>\n**DESCRIPTION:** Mira drags Sage out of the river.\n**TAGS:** 1girl, 1boy, river, wet, dawn')
    ).toEqual({ description: 'Mira drags Sage out of the river.', tags: '1girl, 1boy, river, wet, dawn' })
    expect(parseCgAnswer('Here you go:\n1girl, silver hair, river').tags).toBe('1girl, silver hair, river')
  })
})

describe('AI helper length', () => {
  it('follows the setting, but leaves room in the context', async () => {
    const { helperReplyTokens } = await import('../src/shared/types')
    expect(helperReplyTokens({ contextTokens: 32768, helperTokens: 4096 }, 1 / 2)).toBe(4096)
    expect(helperReplyTokens({ contextTokens: 4096, helperTokens: 4096 }, 1 / 2)).toBe(2048)
    expect(helperReplyTokens({ contextTokens: 32768, helperTokens: NaN }, 1 / 2)).toBe(2048)
    expect(helperReplyTokens({ contextTokens: 512, helperTokens: 4096 }, 1 / 4)).toBe(256)
  })
})
