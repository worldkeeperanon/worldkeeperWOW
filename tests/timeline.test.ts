import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TimelineChange, TimelineEvent } from '../src/shared/types'
import { UniverseManager } from '../src/main/universes/universeManager'
import { MemoryRepository } from '../src/main/memory/memoryRepository'
import { WorldEditor } from '../src/main/memory/worldEditor'
import { Timeline } from '../src/main/memory/timeline'

let root: string
let universes: UniverseManager
let editor: WorldEditor
let repo: MemoryRepository
let timeline: Timeline

const db = () => universes.requireOpenDatabase()
const titles = () => timeline.build().entries.map((e) => (e.type === 'event' ? e.title : `${e.subject}.${e.key}=${e.value}`))
const events = () => timeline.build().entries.filter((e): e is TimelineEvent => e.type === 'event')
/** Waits a few milliseconds, so the next save has a later time than the last one. */
const tick = () => {
  const end = Date.now() + 4
  while (Date.now() < end) {
    /* wait */
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-timeline-'))
  universes = new UniverseManager(join(root, 'Universes'))
  const u = await universes.create({ name: 'Harbour', description: '' })
  await universes.open(u.id)
  editor = new WorldEditor(db)
  repo = new MemoryRepository(db)
  timeline = new Timeline(db)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('building the timeline', () => {
  it('is empty for a new world', () => {
    expect(timeline.build()).toEqual({ entries: [], chats: [] })
  })

  it('puts events in story order with each world change after the event it followed', () => {
    editor.add('character', { name: 'Mara' })
    editor.add('location', { name: 'Saltmere' })
    const before = editor.add('world_state', { subject: 'world', key: 'season', value: 'winter' })
    tick()
    editor.add('event', { title: 'The storm', when: 'Year 1, winter', where: 'Saltmere', participants: 'Mara' })
    tick()
    const spring = editor.edit('world_state', before, { subject: 'world', key: 'season', value: 'spring' })
    tick()
    editor.add('event', { title: 'Mara is crowned' })
    tick()
    editor.add('world_state', { subject: 'Saltmere', key: 'ruler', value: 'Mara' })
    tick()

    expect(titles()).toEqual([
      'The world.season=winter',
      'The storm',
      'The world.season=spring',
      'Mara is crowned',
      'Saltmere.ruler=Mara'
    ])
    const [first, storm1, change] = timeline.build().entries as [TimelineChange, TimelineEvent, TimelineChange]
    expect(first.afterEventId).toBeNull()
    expect(first.isCurrent).toBe(false)
    expect(storm1).toMatchObject({ when: 'Year 1, winter', place: 'Saltmere', participants: expect.arrayContaining(['Mara']) })
    expect(change).toMatchObject({ previous: 'winter', value: 'spring', isCurrent: true, currentId: spring })
    expect(storm1.sources).toEqual([expect.objectContaining({ byYou: true })])
  })

  it('keeps an edited event in its place and its original time', () => {
    const a = editor.add('event', { title: 'First' })
    tick()
    editor.add('world_state', { subject: 'world', key: 'mood', value: 'calm' })
    tick()
    editor.add('event', { title: 'Second' })
    tick()
    // Edited after everything else: it still counts as saved first.
    const newA = editor.edit('event', a, { title: 'First, retold' })
    tick()
    expect(titles()).toEqual(['First, retold', 'The world.mood=calm', 'Second'])
    expect(events()[0]).toMatchObject({ id: newA, edited: true })
    expect(events()[0].createdAt < events()[1].createdAt).toBe(true)
  })

  it('hides removed events and removed facts, but keeps changes that followed a removed event', () => {
    editor.add('event', { title: 'Kept' })
    tick()
    const b = editor.add('event', { title: 'Gone' })
    tick()
    editor.add('world_state', { subject: 'world', key: 'tide', value: 'high' })
    tick()
    const hidden = editor.add('world_state', { subject: 'world', key: 'secret', value: 'x' })
    tick()
    repo.removeRecord('event', b)
    repo.removeRecord('world_state', hidden)
    expect(titles()).toEqual(['Kept', 'The world.tide=high'])
  })

  it('links entries to the chats their sources come from', () => {
    db().prepare(`INSERT INTO conversations (id, title) VALUES ('c1', 'Night at the docks')`).run()
    db().prepare(`INSERT INTO messages (id, conversation_id, role, content) VALUES ('m1', 'c1', 'assistant', 'The ship burned.')`).run()
    const id = editor.add('event', { title: 'The ship burns' })
    tick()
    db()
      .prepare(`INSERT INTO source_refs (id, record_table, record_id, source_type, source_id, excerpt) VALUES ('s1', 'events', ?, 'message', 'm1', 'The ship burned.')`)
      .run(id)
    const view = timeline.build()
    expect(view.chats).toEqual([{ id: 'c1', title: 'Night at the docks' }])
    expect(view.entries[0].chatIds).toEqual(['c1'])
  })
})

describe('moving events', () => {
  it('moves an event earlier or later, records it in history, and changes nothing else', () => {
    for (const t of ['A', 'B', 'C']) editor.add('event', { title: t })
    tick()
    const c = events()[2]
    timeline.moveEvent(c.id, 'earlier')
    expect(events().map((e) => e.title)).toEqual(['A', 'C', 'B'])
    timeline.moveEvent(c.id, 'earlier')
    expect(events().map((e) => e.title)).toEqual(['C', 'A', 'B'])
    timeline.moveEvent(events()[1].id, 'later')
    expect(events().map((e) => e.title)).toEqual(['C', 'B', 'A'])
    expect(() => timeline.moveEvent(c.id, 'earlier')).toThrow(/already the first/)

    const history = editor.historyOf('event', c.id)
    expect(history.filter((h) => h.change === 'move')).toHaveLength(2)
    expect(history.find((h) => h.change === 'create')?.fields?.title).toBe('C')
    const n = db().prepare(`SELECT COUNT(*) AS n FROM events`).get() as { n: number }
    expect(n.n).toBe(3)
  })

  it('takes the world changes that came with an event along when it moves', () => {
    editor.add('event', { title: 'A' })
    tick()
    editor.add('event', { title: 'B' })
    tick()
    editor.add('world_state', { subject: 'world', key: 'weather', value: 'storm' })
    tick()
    timeline.moveEvent(events()[1].id, 'earlier')
    expect(titles()).toEqual(['B', 'The world.weather=storm', 'A'])
  })

  it('numbers everything again when positions are missing', () => {
    for (const t of ['A', 'B', 'C']) editor.add('event', { title: t })
    tick()
    db().prepare('UPDATE events SET sort_order = NULL').run()
    const [, b] = events()
    timeline.moveEvent(b.id, 'later')
    expect(events().map((e) => e.title)).toEqual(['A', 'C', 'B'])
  })

  it('refuses removed or replaced events', () => {
    const a = editor.add('event', { title: 'A' })
    tick()
    editor.add('event', { title: 'B' })
    tick()
    editor.edit('event', a, { title: 'A2' })
    tick()
    expect(() => timeline.moveEvent(a, 'later')).toThrow(/no longer exists/)
  })
})
