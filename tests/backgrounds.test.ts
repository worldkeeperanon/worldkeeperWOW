import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { BackgroundRepository } from '../src/main/images/backgrounds'
import { lastPlaceNamed, sceneBackground } from '../src/shared/sceneBackground'
import type { ScenePlace } from '../src/shared/types'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const NOT_A_PICTURE = new Uint8Array([1, 2, 3, 4])

let root: string
let universes: UniverseManager
let backgrounds: BackgroundRepository

const db = () => universes.requireOpenDatabase()
function addPlace(id: string, name: string, summary = '') {
  db().prepare('INSERT INTO locations (id, name, location_type, summary) VALUES (?, ?, ?, ?)').run(id, name, 'tavern', summary)
}
const imagesFolder = () => join(universes.requireOpenFolder(), 'images')

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-backgrounds-'))
  universes = new UniverseManager(join(root, 'Universes'))
  backgrounds = new BackgroundRepository({
    getDb: () => universes.requireOpenDatabase(),
    getUniverseId: () => universes.openUniverseId ?? '',
    getFolder: () => universes.requireOpenFolder()
  })
  const u = await universes.create({ name: 'Rivers', description: '' })
  await universes.open(u.id)
  addPlace('inn', 'The Rusty Anchor', 'A smoky harbour inn.')
  addPlace('docks', 'Docks')
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('backgrounds of a place', () => {
  it('saves files in the universe folder, and the first becomes the main one', async () => {
    const { view, added } = await backgrounds.add('inn', [{ name: 'a.png', data: PNG }, { name: 'b.png', data: PNG }], 'night')
    expect(view.backgrounds).toHaveLength(2)
    expect(view.mainId).toBe(added[0])
    expect(view.backgrounds[0].label).toBe('night')
    expect(view.backgrounds[0].url).toBe(`wk-image://world/${universes.openUniverseId}/${added[0]}`)
    expect(readdirSync(imagesFolder())).toHaveLength(2)
    expect(backgrounds.filePath(added[1])).toBe(join(imagesFolder(), `${added[1]}.png`))
  })

  it('refuses a file that is not a picture and saves nothing', async () => {
    await expect(backgrounds.add('inn', [{ name: 'a.png', data: PNG }, { name: 'evil.png', data: NOT_A_PICTURE }])).rejects.toThrow()
    expect(backgrounds.forLocation('inn').backgrounds).toHaveLength(0)
  })

  it('moves deleted ones to Deleted, passes the main role on, restores and deletes forever', async () => {
    const { added } = await backgrounds.add('inn', [{ name: 'a.png', data: PNG }, { name: 'b.png', data: PNG }])
    let view = backgrounds.delete('inn', added[0])
    expect(view.mainId).toBe(added[1])
    expect(view.deleted.map((b) => b.id)).toEqual([added[0]])
    view = backgrounds.restore('inn', added[0])
    expect(view.backgrounds).toHaveLength(2)
    expect(view.mainId).toBe(added[1])
    backgrounds.delete('inn', added[0])
    view = backgrounds.purge('inn', added[0])
    expect(view.deleted).toHaveLength(0)
    expect(existsSync(join(imagesFolder(), `${added[0]}.png`))).toBe(false)
    expect(() => backgrounds.purge('inn', added[1])).toThrow(/not in Deleted/)
  })

  it('lists places with a background for chats, using the main one', async () => {
    const { added } = await backgrounds.add('inn', [{ name: 'a.png', data: PNG }, { name: 'b.png', data: PNG }])
    backgrounds.setMain('inn', added[1])
    const places = backgrounds.scenePlaces()
    expect(places).toHaveLength(1)
    expect(places[0].name).toBe('The Rusty Anchor')
    expect(places[0].url).toContain(added[1])
    expect(places[0].backgrounds).toHaveLength(2)
    db().prepare(`UPDATE locations SET archived_at = 'x' WHERE id = 'inn'`).run()
    expect(backgrounds.scenePlaces()).toHaveLength(0)
  })

  it('keeps a chat pin, and clears it when the background is deleted forever', async () => {
    db().prepare(`INSERT INTO conversations (id, title) VALUES ('c1', 'Story')`).run()
    const { added } = await backgrounds.add('docks', [{ name: 'a.png', data: PNG }])
    expect(backgrounds.pin('c1')).toBeNull()
    backgrounds.setPin('c1', added[0])
    expect(backgrounds.pin('c1')).toBe(added[0])
    backgrounds.setPin('c1', 'none')
    expect(backgrounds.pin('c1')).toBe('none')
    backgrounds.setPin('c1', added[0])
    backgrounds.delete('docks', added[0])
    expect(() => backgrounds.setPin('c1', added[0])).toThrow()
    backgrounds.purge('docks', added[0])
    expect(backgrounds.pin('c1')).toBeNull()
  })

  it('gives the place text for a prompt', () => {
    expect(backgrounds.locationText('inn')).toEqual({ name: 'The Rusty Anchor', description: 'tavern. A smoky harbour inn.' })
  })
})

describe('picking the scene background', () => {
  const place = (id: string, name: string): ScenePlace => ({
    locationId: id,
    name,
    url: `wk-image://world/u/${id}`,
    backgrounds: [{ id: `${id}-bg`, url: `wk-image://world/u/${id}`, label: '' }]
  })
  const places = [place('inn', 'The Rusty Anchor'), place('harbor', 'Harbor'), place('old', 'Old Harbor')]

  it('matches whole words, ignoring case, accents and "the"', () => {
    expect(lastPlaceNamed('They walk into the rusty anchor.', places)?.locationId).toBe('inn')
    expect(lastPlaceNamed('Rusty Anchor, at last!', places)?.locationId).toBe('inn')
    expect(lastPlaceNamed('Harborview is far away.', places)).toBeNull()
  })

  it('picks the place named last, and the longer name at the same spot', () => {
    expect(lastPlaceNamed('She left the Rusty Anchor and walked to the harbor.', places)?.locationId).toBe('harbor')
    expect(lastPlaceNamed('Waves crash against the Old Harbor walls.', places)?.locationId).toBe('old')
  })

  it('keeps the last named place until another one comes up', () => {
    const texts = ['We meet at the Rusty Anchor.', 'Mira orders a drink.', '(Mira) "Another one."']
    expect(sceneBackground(texts, places, null)).toMatchObject({ url: 'wk-image://world/u/inn', pinned: false })
    expect(sceneBackground([...texts, 'Later, down at the harbor.'], places, null).place?.locationId).toBe('harbor')
    expect(sceneBackground(['Nothing here.'], places, null).url).toBeNull()
  })

  it('follows the chat pin, or shows none', () => {
    expect(sceneBackground(['At the harbor.'], places, 'inn-bg')).toMatchObject({ url: 'wk-image://world/u/inn', pinned: true })
    expect(sceneBackground(['At the harbor.'], places, 'none')).toMatchObject({ url: null, pinned: true })
    // A pin to a background that is gone falls back to picking automatically.
    expect(sceneBackground(['At the harbor.'], places, 'gone').place?.locationId).toBe('harbor')
  })
})
