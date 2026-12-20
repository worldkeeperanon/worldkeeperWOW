import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { WorldEditor } from '../src/main/memory/worldEditor'
import { BondRepository } from '../src/main/bonds/bondRepository'
import { CheckpointRepository } from '../src/main/checkpoints/checkpointRepository'

let root: string
let universes: UniverseManager
let chat: ChatService
let editor: WorldEditor
let bonds: BondRepository
let checkpoints: CheckpointRepository

const db = () => universes.requireOpenDatabase()
const one = <T>(sql: string, ...p: string[]) => db().prepare(sql).get(...p) as T
const count = (sql: string, ...p: string[]) => Number(one<{ n: number }>(sql, ...p).n)
const idOf = (table: string, name: string) => one<{ id: string }>(`SELECT id FROM ${table} WHERE name = ?`, name).id
const leafOf = (conversationId: string) =>
  one<{ active_leaf_id: string | null }>('SELECT active_leaf_id FROM conversations WHERE id = ?', conversationId).active_leaf_id
const fact = (key: string) =>
  one<{ value: string } | undefined>(
    'SELECT value FROM world_state WHERE key = ? AND superseded_by_id IS NULL AND archived_at IS NULL',
    key
  )?.value

/** A narrator chat with a saved "Story start", like a chat made in the app. */
function makeChat(title = 'Docks') {
  const view = chat.repo.createConversation({ title, userName: 'Sage', userPersona: '', openingScene: '(Narrator)\nThe docks are quiet.' })
  checkpoints.saveStart(view.id)
  return { id: view.id, first: view.messages[0].id }
}

function say(conversationId: string, parent: string, text: string) {
  const u = chat.repo.addMessage(conversationId, parent, 'user', text, null)
  return chat.repo.addMessage(conversationId, u, 'assistant', `(Narrator)\n${text} The sea answers.`, null)
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-checkpoints-'))
  universes = new UniverseManager(join(root, 'Universes'))
  const settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  chat = new ChatService(universes, settings, async (req) => {
    req.onText('(Narrator)\nThe tide turns.')
    return { text: '(Narrator)\nThe tide turns.', finishReason: 'stop', stopped: false }
  })
  editor = new WorldEditor(db)
  bonds = new BondRepository(db)
  checkpoints = new CheckpointRepository(db)
  const u = await universes.create({ name: 'Harbour', description: '' })
  await universes.open(u.id)
  editor.add('character', { name: 'Mira', summary: 'A ferry captain.' })
  editor.add('world_state', { subject: 'world', key: 'season', value: 'summer' })
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('saving', () => {
  it('saves a Story start and checkpoints on a Main route, with counts', () => {
    const c = makeChat()
    const a = say(c.id, c.first, 'I board the ferry.')
    checkpoints.save(c.id, 'On the ferry')
    const view = checkpoints.forChat(c.id)
    expect(view.routes).toHaveLength(1)
    expect(view.routes[0]).toMatchObject({ name: 'Main route', current: true })
    expect(view.routes[0].checkpoints.map((x) => x.label)).toEqual(['On the ferry', 'Story start'])
    const saved = view.routes[0].checkpoints[0]
    expect(saved.counts).toMatchObject({ memories: 2, messages: 3 })
    expect(saved.messageSpeaker).toBe('Narrator')
    expect(saved.messageExcerpt).toContain('The sea answers')
    expect(leafOf(c.id)).toBe(a)
  })

  it('never rewrites a checkpoint, and Remove only hides it', () => {
    const c = makeChat()
    const id = checkpoints.save(c.id, 'Keep me')
    expect(() => db().prepare("UPDATE checkpoints SET label = 'x' WHERE id = ?").run(id)).toThrow(/never changes/)
    expect(() => db().prepare('DELETE FROM checkpoints WHERE id = ?').run(id)).toThrow(/only together with their chat/)
    checkpoints.setHidden(id, true)
    expect(checkpoints.forChat(c.id).routes[0].checkpoints.map((x) => x.label)).toEqual(['Story start'])
    expect(checkpoints.forChat(c.id).hiddenCount).toBe(1)
    checkpoints.setHidden(id, false)
    expect(checkpoints.forChat(c.id).hiddenCount).toBe(0)
  })
})

describe('rewinding', () => {
  it('puts the chat and the world back, and can be undone', () => {
    const c = makeChat()
    const a1 = say(c.id, c.first, 'I board the ferry.')
    const cp = checkpoints.save(c.id, 'On the ferry')

    // What happens after the checkpoint.
    const a2 = say(c.id, a1, 'I steal the captain’s key.')
    editor.add('character', { name: 'Old Tomas', summary: 'A smuggler.' })
    editor.edit('character', idOf('characters', 'Mira'), { name: 'Mira', summary: 'A ferry captain who now hates thieves.' })
    const season = one<{ id: string }>("SELECT id FROM world_state WHERE key = 'season' AND superseded_by_id IS NULL").id
    editor.edit('world_state', season, { subject: 'world', key: 'season', value: 'winter' })
    editor.add('thread', { title: 'The stolen key', type: 'secret', description: 'Who took it?' })
    bonds.adjust(c.id, idOf('characters', 'Mira'), { trust: -4, affection: 0, respect: 0, feeling: 'betrayed', why: '' })

    const preview = checkpoints.preview(cp)
    const lines = preview.changes.map((x) => `${x.action} ${x.kind} ${x.name}`)
    expect(lines).toEqual(
      expect.arrayContaining([
        'remove Character Old Tomas',
        'revert Character Mira',
        'remove Story thread The stolen key',
        'revert World fact World: season',
        'remove Bond Mira'
      ])
    )
    expect(preview.chatGoesTo).toContain('I board the ferry')
    // A preview changes nothing.
    expect(fact('season')).toBe('"winter"')

    const result = checkpoints.rewind(cp)
    expect(result.changed).toBe(preview.changes.length)
    expect(leafOf(c.id)).toBe(a1)
    expect(one<{ archived_at: string | null }>("SELECT archived_at FROM characters WHERE name = 'Old Tomas'").archived_at).not.toBeNull()
    expect(one<{ summary: string }>("SELECT summary FROM characters WHERE name = 'Mira'").summary).toBe('A ferry captain.')
    expect(fact('season')).toBe('"summer"')
    // The world fact got a new row on top: three versions, nothing rewritten.
    expect(count("SELECT COUNT(*) AS n FROM world_state WHERE key = 'season'")).toBe(3)
    expect(count('SELECT COUNT(*) AS n FROM story_threads WHERE archived_at IS NULL')).toBe(0)
    expect(bonds.forChat(c.id, 'Sage', () => null).bonds).toHaveLength(0)
    expect(bonds.forPrompt(c.id)).toHaveLength(0)
    // Every change was written to record_history.
    expect(count("SELECT COUNT(*) AS n FROM record_history WHERE changed_by = 'system'")).toBe(result.changed)

    // The later messages are still there, as another branch.
    expect(count('SELECT COUNT(*) AS n FROM messages WHERE id = ?', a2)).toBe(1)

    // Undo: go to the automatic "Before rewinding" checkpoint.
    const undo = checkpoints.forChat(c.id).routes[0].checkpoints.find((x) => x.id === result.undoCheckpointId)!
    expect(undo).toMatchObject({ kind: 'before-rewind', label: 'Before rewinding to "On the ferry"' })
    checkpoints.rewind(undo.id)
    expect(leafOf(c.id)).toBe(a2)
    expect(one<{ archived_at: string | null }>("SELECT archived_at FROM characters WHERE name = 'Old Tomas'").archived_at).toBeNull()
    expect(one<{ summary: string }>("SELECT summary FROM characters WHERE name = 'Mira'").summary).toContain('hates thieves')
    expect(fact('season')).toBe('"winter"')
    expect(bonds.forChat(c.id, 'Sage', () => null).bonds[0]).toMatchObject({ trust: -4, feeling: 'betrayed' })
  })

  it('keeps going from the rewound message, and a bond hidden by a rewind starts again from zero', () => {
    const c = makeChat()
    const a1 = say(c.id, c.first, 'I wave at Mira.')
    const cp = checkpoints.save(c.id, 'Wave')
    bonds.adjust(c.id, idOf('characters', 'Mira'), { trust: 3, affection: 0, respect: 0, feeling: 'warm', why: '' })
    checkpoints.rewind(cp)
    const next = say(c.id, leafOf(c.id)!, 'I bow instead.')
    expect(chat.repo.getConversation(c.id).messages.map((m) => m.id)).toContain(a1)
    expect(leafOf(c.id)).toBe(next)
    bonds.adjust(c.id, idOf('characters', 'Mira'), { trust: 1, affection: 0, respect: 0, feeling: 'polite', why: '' })
    expect(bonds.forChat(c.id, 'Sage', () => null).bonds[0]).toMatchObject({ trust: 1, feeling: 'polite' })
  })

  it('reverts an edited timeline event and leaves personas and pictures alone', () => {
    const c = makeChat()
    editor.add('event', { title: 'The ferry sinks', description: 'It went down fast.' })
    const cp = checkpoints.save(c.id, 'Before the edit')
    const ev = one<{ id: string }>("SELECT id FROM events WHERE title = 'The ferry sinks'").id
    editor.edit('event', ev, { title: 'The ferry nearly sinks', description: 'It was close.' })
    db().prepare("INSERT INTO characters (id, name, is_persona) VALUES ('me', 'Sage', 1)").run()
    checkpoints.rewind(cp)
    const live = db().prepare("SELECT title FROM events WHERE status = 'canon' AND archived_at IS NULL").all() as Array<{ title: string }>
    expect(live.map((r) => r.title)).toEqual(['The ferry sinks'])
    // The persona copied in after the checkpoint is still there.
    expect(one<{ archived_at: string | null }>("SELECT archived_at FROM characters WHERE id = 'me'").archived_at).toBeNull()
  })

  it('goes back to the nearest message that still exists', () => {
    const c = makeChat()
    const a1 = say(c.id, c.first, 'One.')
    const a2 = say(c.id, a1, 'Two.')
    const cp = checkpoints.save(c.id, 'At two')
    chat.repo.deleteMessage(c.id, a2)
    say(c.id, a1, 'Something else.')
    checkpoints.rewind(cp)
    // a2's question is still there; the reply itself was deleted.
    const leaf = leafOf(c.id)!
    expect(one<{ parent_message_id: string }>('SELECT parent_message_id FROM messages WHERE id = ?', leaf).parent_message_id).toBe(a1)
  })
})

describe('routes', () => {
  it('branches a what-if route that keeps its own world, and flips back and forth', () => {
    const c = makeChat()
    const a1 = say(c.id, c.first, 'The gate opens.')
    const fork = checkpoints.save(c.id, 'At the gate')
    const mainTip = say(c.id, a1, 'I go left.')
    editor.add('location', { name: 'Left tunnel' })

    checkpoints.startRoute(fork, 'Went right')
    let view = checkpoints.forChat(c.id)
    expect(view.routes[0]).toMatchObject({ name: 'Went right', current: true, startedFrom: 'At the gate' })
    expect(view.routes[1].checkpoints[0]).toMatchObject({ kind: 'route-tip', label: 'Where you left "Main route"' })
    expect(leafOf(c.id)).toBe(a1)
    expect(count("SELECT COUNT(*) AS n FROM locations WHERE archived_at IS NULL AND name = 'Left tunnel'")).toBe(0)

    const rightTip = say(c.id, a1, 'I go right.')
    editor.add('location', { name: 'Right stairs' })

    const mainRoute = view.routes[1].id
    const preview = checkpoints.previewRoute(mainRoute)
    expect(preview.changes.map((x) => `${x.action} ${x.name}`)).toEqual(
      expect.arrayContaining(['remove Right stairs', 'restore Left tunnel'])
    )
    checkpoints.switchRoute(mainRoute)
    expect(leafOf(c.id)).toBe(mainTip)
    expect(count("SELECT COUNT(*) AS n FROM locations WHERE archived_at IS NULL AND name = 'Left tunnel'")).toBe(1)
    expect(count("SELECT COUNT(*) AS n FROM locations WHERE archived_at IS NULL AND name = 'Right stairs'")).toBe(0)

    view = checkpoints.forChat(c.id)
    const right = view.routes.find((r) => r.name === 'Went right')!
    checkpoints.switchRoute(right.id)
    expect(leafOf(c.id)).toBe(rightTip)
    expect(count("SELECT COUNT(*) AS n FROM locations WHERE archived_at IS NULL AND name = 'Right stairs'")).toBe(1)
    expect(() => checkpoints.switchRoute(right.id)).toThrow(/already on that route/)

    checkpoints.renameRoute(right.id, 'The right path')
    expect(checkpoints.forChat(c.id).routes[0].name).toBe('The right path')
  })

  it('does not save a second identical automatic checkpoint', () => {
    const c = makeChat()
    const cp = checkpoints.save(c.id, 'Same')
    const r1 = checkpoints.rewind(cp)
    expect(r1.undoCheckpointId).toBe(cp)
    expect(count('SELECT COUNT(*) AS n FROM checkpoints')).toBe(2)
  })
})

describe('deleting the chat', () => {
  it('takes its checkpoints and routes with it', () => {
    const c = makeChat()
    const cp = checkpoints.save(c.id, 'x')
    checkpoints.startRoute(cp, 'Other')
    chat.repo.deleteConversation(c.id)
    chat.repo.purgeConversation(c.id)
    expect(count('SELECT COUNT(*) AS n FROM checkpoints')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM story_routes')).toBe(0)
  })
})

describe('things deleted forever since', () => {
  it('skips them instead of bringing them back or failing', () => {
    const c = makeChat()
    editor.add('location', { name: 'Old Pier' })
    editor.add('event', { title: 'Storm at the pier', where: 'Old Pier' })
    editor.add('world_state', { subject: 'world', key: 'weather', value: 'stormy' })
    const cp = checkpoints.save(c.id, 'Before')
    // Pretend another feature deleted these rows forever.
    const pier = idOf('locations', 'Old Pier')
    const weather = one<{ id: string }>("SELECT id FROM world_state WHERE key = 'weather'").id
    db().exec('DROP TRIGGER world_state_no_delete; DROP TRIGGER events_no_delete;')
    db().prepare("UPDATE events SET location_id = NULL, title = title WHERE title = 'Storm at the pier'").run()
    db().prepare('DELETE FROM source_refs WHERE record_id IN (?, ?)').run(pier, weather)
    db().prepare('DELETE FROM locations WHERE id = ?').run(pier)
    db().prepare('DELETE FROM world_state WHERE id = ?').run(weather)
    const preview = checkpoints.preview(cp)
    expect(preview.missing).toBe(2)
    expect(() => checkpoints.rewind(cp)).not.toThrow()
    expect(count("SELECT COUNT(*) AS n FROM world_state WHERE key = 'weather'")).toBe(0)
    // The event could not point at the deleted place again, so its link stays empty.
    expect(one<{ location_id: string | null }>("SELECT location_id FROM events WHERE title = 'Storm at the pier'").location_id).toBeNull()
  })
})

describe('the way back after a rewind', () => {
  it('is never a checkpoint you removed from the list', () => {
    const c = makeChat()
    const a = say(c.id, c.first, 'I board the ferry.')
    const kept = checkpoints.save(c.id, 'On the ferry')
    checkpoints.setHidden(kept, true)
    const start = checkpoints.forChat(c.id).routes[0].checkpoints.find((x) => x.label === 'Story start')!
    const result = checkpoints.rewind(start.id)
    // The undo point must be visible in the list, or "undo it from Checkpoints" leads nowhere.
    const visible = checkpoints.forChat(c.id).routes.flatMap((r) => r.checkpoints).map((x) => x.id)
    expect(visible).toContain(result.undoCheckpointId)
    checkpoints.rewind(result.undoCheckpointId)
    expect(leafOf(c.id)).toBe(a)
  })
})
