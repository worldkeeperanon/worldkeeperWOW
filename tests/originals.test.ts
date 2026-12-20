import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { MemoryRepository } from '../src/main/memory/memoryRepository'
import { WorldEditor } from '../src/main/memory/worldEditor'
import { ImportService } from '../src/main/import/importService'
import { MAX_LISTED_ORIGINALS, originalBlurb, originalsSection } from '../src/main/chat/promptBuilder'
import { isOriginalYes, originalFlag } from '../src/shared/memoryFields'

let root: string
let universes: UniverseManager
let editor: WorldEditor
let repo: MemoryRepository
let imports: ImportService

const db = () => universes.requireOpenDatabase()

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-oc-'))
  universes = new UniverseManager(join(root, 'Universes'))
  const u = await universes.create({ name: 'Thornfield', description: '' })
  await universes.open(u.id)
  editor = new WorldEditor(db)
  repo = new MemoryRepository(db)
  imports = new ImportService(universes)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

const tag = (kind: string, fields?: Record<string, string>) => ({ extensions: { worldkeeper: { kind, fields } } })
const importBook = (fileName: string, entries: Record<string, unknown>, replaces = false) => {
  const preview = imports.previewBytes(fileName, Buffer.from(JSON.stringify({ name: 'fantasy', entries })))
  imports.confirm({
    token: preview.token,
    cardUse: 'skip',
    entries: preview.entries.map((e) => ({ index: e.index, kind: e.suggestedKind as never })),
    ...(replaces ? { replacesImportId: preview.earlierImports[0].id } : {})
  })
  return repo.approveMany(repo.listProposals().map((p) => p.id))
}

describe('the OC tag', () => {
  it('reads yes and no loosely', () => {
    expect(['yes', 'Y', 'true', 'OC', 'original'].every(isOriginalYes)).toBe(true)
    expect(isOriginalYes('maybe')).toBe(false)
    expect(originalFlag('Yes')).toBe('yes')
    expect(originalFlag('no')).toBe('no')
    expect(originalFlag('')).toBe('')
  })

  it('is set and cleared in the world editor, shows on the record, and is counted on the Overview', async () => {
    const id = editor.add('character', { name: 'Liesel Hartwell', original: 'yes', summary: 'A gentle first-year.' })
    editor.add('character', { name: 'Tobin Marsh' })
    let chars = repo.worldMemory().characters
    expect(chars.find((c) => c.title === 'Liesel Hartwell')?.isOriginal).toBe(true)
    expect(chars.find((c) => c.title === 'Tobin Marsh')?.isOriginal).toBeFalsy()
    expect((await universes.describeOpen())!.tableCounts.original_characters).toBe(1)
    expect(repo.originalCast().map((c) => c.name)).toEqual(['Liesel Hartwell'])

    editor.edit('character', id, { name: 'Liesel Hartwell', original: 'no', summary: 'A gentle first-year.' })
    chars = repo.worldMemory().characters
    expect(chars.find((c) => c.title === 'Liesel Hartwell')?.isOriginal).toBeFalsy()
    expect((await universes.describeOpen())!.tableCounts.original_characters).toBe(0)
    expect(repo.originalCast()).toEqual([])
  })

  it('comes in from a tagged lorebook, and an update that does not mention it keeps it', async () => {
    const v1 = {
      '0': { key: ['Liesel Hartwell'], comment: 'Liesel Hartwell', content: 'Role: First-year sorcerer who befriends curses. Original character.', ...tag('character', { original: 'yes' }) },
      '1': { key: ['Wren Holloway'], comment: 'Wren Holloway', content: 'A shikigami user.', ...tag('character') }
    }
    expect(importBook('Thornfield Kaisen (full lorebook).json', v1)).toMatchObject({ failed: 0 })
    expect(repo.originalCast().map((c) => c.name)).toEqual(['Liesel Hartwell'])

    // A newer file that leaves the tag out entirely does not untag her; a "yes" on Wren tags him.
    const v2 = {
      '0': { key: ['Liesel Hartwell'], comment: 'Liesel Hartwell', content: 'Role: First-year. Now with 91 spirits.', ...tag('character') },
      '1': { key: ['Wren Holloway'], comment: 'Wren Holloway', content: 'A shikigami user.', ...tag('character', { original: 'yes' }) }
    }
    expect(importBook('Thornfield Kaisen (full lorebook).json', v2, true)).toMatchObject({ failed: 0 })
    expect(repo.originalCast().map((c) => c.name).sort()).toEqual(['Liesel Hartwell', 'Wren Holloway'])
    expect((await universes.describeOpen())!.tableCounts.original_characters).toBe(2)
  })

  it('skips removed characters', () => {
    const id = editor.add('character', { name: 'Liesel Hartwell', original: 'yes' })
    db().prepare(`UPDATE characters SET archived_at = datetime('now') WHERE id = ?`).run(id)
    expect(repo.originalCast()).toEqual([])
  })
})

describe('the narrator\'s OC list', () => {
  it('names every OC with a short blurb, leaves out you, and asks for equal treatment', () => {
    const text = originalsSection(
      [
        { name: 'Liesel Hartwell', summary: 'Age: 15\nRole: First-year sorcerer who befriends curses. She is shy.' },
        { name: 'Nell Brightwater', summary: 'Nell Brightwater\nA tough first-year with a pretty face. He hates that.' },
        { name: 'Sage', summary: 'You.' }
      ],
      'Sage'
    )!
    expect(text).toContain('Never fall back on only the famous characters')
    expect(text).toContain('- Liesel Hartwell: First-year sorcerer who befriends curses.')
    expect(text).toContain('- Nell Brightwater: A tough first-year with a pretty face.')
    expect(text).not.toContain('Sage')
  })

  it('stays quiet with no OCs and caps a very long list', () => {
    expect(originalsSection([], 'Sage')).toBeNull()
    const many = Array.from({ length: MAX_LISTED_ORIGINALS + 3 }, (_, i) => ({ name: `OC ${i}`, summary: '' }))
    const text = originalsSection(many, 'Sage')!
    expect(text).toContain('- OC 0')
    expect(text).not.toContain(`- OC ${MAX_LISTED_ORIGINALS}\n`)
    expect(text).toContain('...and 3 more.')
  })

  it('keeps blurbs short and drops the "Original character." label', () => {
    expect(originalBlurb('Role: Librarian of the archive. Original character.', 'Agnes')).toBe('Librarian of the archive.')
    expect(originalBlurb('**Name:** Dorian\n**Occupation:** Cook', 'Dorian')).toBe('Cook')
    expect(originalBlurb('x'.repeat(300), 'X').length).toBeLessThanOrEqual(140)
  })
})

describe('OC blurbs from real sheets', () => {
  it('skips headings and drops a leading label', () => {
    expect(originalBlurb('Basic Information\nSaskia is a cursed vessel who smiles too much.', 'Saskia Morvane')).toBe('Saskia is a cursed vessel who smiles too much.')
    expect(originalBlurb('Species: Grade 4 cursed spirit, joined to Liesel.', 'Mochi')).toBe('Grade 4 cursed spirit, joined to Liesel.')
  })
})

describe('the OC list and your own persona', () => {
  it("leaves out OCs that belong to the character you play, and keeps everyone else", () => {
    const text = originalsSection(
      [
        { name: 'Mochi', summary: 'Species: Grade 4 cursed spirit, joined to Liesel Hartwell through Cursed Spirit Integration.' },
        { name: 'Nell Brightwater', summary: 'Role: First-year student sorcerer at Tokyo Thornfield High.' },
        { name: 'Liesel Hartwell', summary: 'Role: First-year.' }
      ],
      'Liesel Hartwell'
    )!
    expect(text).toContain('- Nell Brightwater')
    expect(text).not.toContain('Mochi')
    expect(originalsSection([{ name: 'Mochi', summary: 'Species: spirit, joined to Liesel Hartwell.' }], 'Nell Brightwater')).toContain('- Mochi')
  })
})
