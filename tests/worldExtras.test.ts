import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { MemoryService } from '../src/main/memory/memoryService'
import { parseFacts } from '../src/main/memory/parseFacts'
import { ClockRepository } from '../src/main/world/clockRepository'
import { RumourRepository, rumourSection } from '../src/main/world/rumourRepository'
import { MapRepository } from '../src/main/world/mapRepository'
import { CheckpointRepository } from '../src/main/checkpoints/checkpointRepository'
import { buildNarratorPrompt } from '../src/main/chat/promptBuilder'
import { buildExtractionPrompt } from '../src/main/memory/extractionPrompt'
import {
  advanceClock,
  cleanCalendar,
  dateOf,
  dayOf,
  festivalsOn,
  formatDate,
  laterToday,
  parseDaysPassed,
  parseTimeOfDay,
  realDay,
  upcomingFestivals,
  FANTASY_MONTHS,
  FANTASY_WEEKDAYS,
  backgroundTime
} from '../src/shared/calendar'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'
import type { NarratorProfile } from '../src/shared/types'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let memory: MemoryService
let clocks: ClockRepository
let rumours: RumourRepository
let answers: string[]
let requests: CompletionRequest[]

const db = () => universes.requireOpenDatabase()
const count = (sql: string, ...p: string[]) => Number((db().prepare(sql).get(...p) as { n: number }).n)

async function fakeAi(req: CompletionRequest): Promise<CompletionResult> {
  requests.push(req)
  const text = answers.shift() ?? '{"facts":[]}'
  req.onText(text)
  return { text, finishReason: 'stop', stopped: false }
}

function makeChat(title = 'Docks') {
  const view = chat.repo.createConversation({ title, userName: 'Sage', userPersona: '', openingScene: '(Narrator)\nThe docks are quiet.' })
  const first = view.messages[0].id
  const u = chat.repo.addMessage(view.id, first, 'user', 'I pull Mira out of the water and we rest at the Rusty Anchor.', null)
  const a = chat.repo.addMessage(view.id, u, 'assistant', '(Narrator)\nThe next morning, sunlight spills across the harbour. Everyone at the Rusty Anchor is talking about the rescue.', null)
  return { id: view.id, u, a }
}

const REAL = cleanCalendar({ style: 'real', startDay: realDay(2018, 6, 4), configured: true })
const FANTASY = cleanCalendar({ style: 'custom', months: FANTASY_MONTHS, weekdays: FANTASY_WEEKDAYS, yearSuffix: 'AR', startDay: 0, configured: true })

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-extras-'))
  universes = new UniverseManager(join(root, 'Universes'))
  settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  answers = []
  requests = []
  chat = new ChatService(universes, settings, async (req) => {
    req.onText('(Narrator)\nThe tide turns.')
    return { text: '(Narrator)\nThe tide turns.', finishReason: 'stop', stopped: false }
  })
  memory = new MemoryService(universes, settings, () => {}, fakeAi)
  clocks = new ClockRepository(db)
  rumours = new RumourRepository(db)
  const u = await universes.create({ name: 'Harbour', description: 'A misty port town.' })
  await universes.open(u.id)
  db().prepare("INSERT INTO locations (id, name, summary) VALUES ('town', 'Saltmere', 'A port town.')").run()
  db().prepare("INSERT INTO locations (id, name, summary, parent_location_id) VALUES ('inn', 'Rusty Anchor', 'An inn.', 'town')").run()
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('calendar maths', () => {
  it('names real dates, with weekdays and seasons', () => {
    expect(formatDate(REAL, realDay(2018, 6, 4))).toBe('Monday 4 June 2018')
    expect(dateOf(REAL, realDay(2018, 12, 25)).season).toBe('winter')
    expect(dateOf({ ...REAL, southern: true }, realDay(2018, 12, 25)).season).toBe('summer')
    expect(formatDate(REAL, realDay(2077, 10, 31))).toBe('Sunday 31 October 2077')
    expect(dayOf(REAL, 2018, 6, 4)).toBe(realDay(2018, 6, 4))
  })

  it('counts custom months and years, both ways', () => {
    const d = dayOf(FANTASY, 412, 11, 14)
    const date = dateOf(FANTASY, d)
    expect([date.year, date.month, date.day, date.monthName, date.season]).toEqual([412, 11, 14, 'Frostcall', 'autumn'])
    expect(formatDate(FANTASY, d)).toMatch(/^\w+day, 14 Frostcall, Year 412 AR$/)
    // Last day of the year rolls into the next.
    expect(dateOf(FANTASY, dayOf(FANTASY, 1, 12, 30) + 1)).toMatchObject({ year: 2, month: 1, day: 1 })
  })

  it('finds festivals today and coming up, across New Year', () => {
    const c = cleanCalendar({ ...REAL, festivals: [{ id: 'h', name: 'Halloween', month: 10, day: 31, days: 1, about: '' }, { id: 'ny', name: 'New Year', month: 12, day: 31, days: 3, about: '' }] })
    expect(festivalsOn(c, realDay(2018, 10, 31)).map((f) => f.name)).toEqual(['Halloween'])
    expect(festivalsOn(c, realDay(2019, 1, 2)).map((f) => f.name)).toEqual(['New Year'])
    expect(upcomingFestivals(c, realDay(2018, 10, 25))).toEqual([{ festival: c.festivals[0], inDays: 6 }])
  })

  it('reads time from you or the AI', () => {
    expect(parseDaysPassed('+3')).toBe(3)
    expect(parseDaysPassed('a week')).toBe(7)
    expect(parseDaysPassed('two days')).toBe(2)
    expect(parseDaysPassed('-2')).toBe(0)
    expect(parseDaysPassed('a few hours')).toBe(0)
    expect(parseTimeOfDay('Noon')).toBe('midday')
    expect(parseTimeOfDay('late-night')).toBe('late night')
    expect(parseTimeOfDay('dusk')).toBe('evening')
    expect(parseTimeOfDay('banana')).toBeNull()
    expect(advanceClock({ day: 10, timeOfDay: 'night' }, { days: 0, timeOfDay: 'morning' })).toEqual({ day: 11, timeOfDay: 'morning', rolledOver: true })
    expect(advanceClock({ day: 10, timeOfDay: 'morning' }, { days: 2, timeOfDay: null })).toEqual({ day: 12, timeOfDay: 'morning', rolledOver: false })
    expect(laterToday({ day: 3, timeOfDay: 'late night' })).toEqual({ day: 4, timeOfDay: 'dawn' })
    expect(backgroundTime('harbour at night')).toBe('night')
    expect(backgroundTime('sunset')).toBe('evening')
  })
})

describe('chat clock', () => {
  it('starts at the calendar start, moves by hand, and keeps every step', () => {
    clocks.saveConfig(REAL)
    const { id } = makeChat()
    expect(clocks.now(id)).toEqual({ day: realDay(2018, 6, 4), timeOfDay: 'morning', started: false })
    clocks.move(id, { kind: 'later' })
    clocks.move(id, { kind: 'skip', days: 2, timeOfDay: 'evening' })
    const view = clocks.view(id)
    expect(view.day).toBe(realDay(2018, 6, 6))
    expect(view.timeOfDay).toBe('evening')
    expect(view.history).toHaveLength(2)
    expect(view.history[0].daysPassed).toBe(2)
    expect(() => db().prepare('UPDATE chat_clock SET day = 1').run()).toThrow(/cannot be rewritten/)
    expect(count("SELECT COUNT(*) AS n FROM record_history WHERE record_table = 'chat_clock'")).toBe(2)
  })

  it('tells the narrator the date and festivals only once a calendar is set up', () => {
    const { id } = makeChat()
    expect(clocks.promptSection(id)).toBeNull()
    clocks.saveConfig({ ...REAL, festivals: [{ id: 'g', name: 'Goodwill Event', month: 6, day: 8, days: 2, about: 'Tokyo and Kyoto students compete.' }] })
    const text = clocks.promptSection(id)!
    expect(text).toContain('morning, Monday 4 June 2018 (summer)')
    expect(text).toContain('Coming up: Goodwill Event in 4 days.')
    const prompt = buildNarratorPrompt({
      universeName: 'Harbour',
      universeDescription: '',
      narrator: chat.repo.getNarrator() as NarratorProfile,
      userName: 'Sage',
      userPersona: '',
      memory: null,
      history: [{ role: 'user', content: 'Hi' }],
      contextTokens: 8000,
      maxTokens: 500,
      clock: text,
      rumours: 'People say things.'
    })
    expect(prompt.parts.map((p) => p.label)).toEqual(expect.arrayContaining(['Date & time', 'Rumours']))
  })

  it('Find memories asks for time only with a calendar, and approving moves the clock', async () => {
    const { id, a } = makeChat()
    expect(buildExtractionPrompt({ characterName: null, userName: 'Sage', context: [], messages: [], known: [] })[0].content).not.toContain('"type":"time"')
    clocks.saveConfig(REAL)
    answers.push(JSON.stringify({ facts: [{ type: 'time', days: '+1', time_of_day: 'morning', why: 'they slept', message: 2, quote: 'The next morning' }] }))
    await memory.scan(id)
    expect(requests[0].messages[0].content).toContain('"type":"time"')
    expect(requests[0].messages[1].content).toContain('STORY TIME before these messages: morning, monday 4 june 2018')
    const [p] = memory.repo.listProposals()
    expect(p.kind).toBe('time')
    expect(p.warnings.join(' ')).toContain('Approving makes it Morning, Tuesday 5 June 2018')
    memory.repo.approve(p.id)
    expect(clocks.now(id)).toMatchObject({ day: realDay(2018, 6, 5), timeOfDay: 'morning', started: true })
    // An event from the same message is dated by the clock step at that message.
    const ev = parseFacts(JSON.stringify({ facts: [{ type: 'event', title: 'Mira rescued', message: 1, quote: 'The next morning' }] }), [{ id: a, role: 'assistant', content: 'The next morning, sunlight' }])
    const scan = memory.repo.startScan(id, false, null)
    memory.repo.addProposals(scan, id, null, ev.facts)
    memory.repo.approve(memory.repo.listProposals()[0].id)
    const cal = clocks.calendarView()
    const day = cal.days[realDay(2018, 6, 5)]
    expect(day.map((e) => e.title)).toEqual(expect.arrayContaining(['Mira rescued', '1 day passed']))
  })

  it('drops time facts that move nothing', () => {
    const r = parseFacts(JSON.stringify({ facts: [{ type: 'time', days: '0', time_of_day: 'whenever', message: 1, quote: 'hello there' }] }), [{ id: 'm', role: 'user', content: 'hello there' }])
    expect(r.facts).toHaveLength(0)
  })
})

describe('rumours', () => {
  it('Listen for rumours makes suggestions; keeping one saves it for the chat and the narrator', async () => {
    clocks.saveConfig(REAL)
    const { id } = makeChat()
    answers.push(JSON.stringify({ rumours: [
      { kind: 'rumour', headline: 'They say Sage wrestled a sea serpent to save Mira.', details: 'Fishermen swear by it.', heard_at: 'the Rusty Anchor', truth: 'exaggerated', message: 2, quote: 'talking about the rescue' },
      { kind: 'news', headline: 'Harbour master closes the east pier.', heard_at: 'the notice board', truth: 'true', message: 2, quote: 'nonsense quote not found' }
    ] }))
    const result = await memory.listenForRumours(id)
    expect(result.created).toBe(2)
    const pending = memory.repo.listProposals().filter((p) => p.kind === 'rumour')
    expect(pending.map((p) => p.fields.type)).toEqual(['rumour', 'news'])
    memory.repo.approve(pending[0].id)
    memory.repo.reject(pending[1].id)
    const [r] = rumours.list()
    expect(r).toMatchObject({ conversationId: id, kind: 'rumour', truth: 'exaggerated', heardAt: 'the Rusty Anchor', storyDay: realDay(2018, 6, 4) })
    expect(rumourSection(rumours.forPrompt(id))).toContain('wrestled a sea serpent')
    // A rumour told everywhere reaches every chat; faded ones do not.
    rumours.add({ kind: 'news', headline: 'The king is ill.', details: '', heardAt: '', truth: 'unknown', conversationId: null })
    const other = makeChat('Other')
    expect(rumours.forPrompt(other.id).map((x) => x.headline)).toEqual(['The king is ill.'])
    rumours.setStatus(r.id, 'faded')
    expect(rumours.forPrompt(id).map((x) => x.headline)).toEqual(['The king is ill.'])
    expect(() => rumours.purge(rumours.list().find((x) => x.status === 'active')!.id)).toThrow(/faded/)
    rumours.purge(r.id)
    expect(rumours.list()).toHaveLength(1)
  })

  it('deleting a chat forever takes its clock and rumours with it', async () => {
    clocks.saveConfig(REAL)
    const { id } = makeChat()
    clocks.move(id, { kind: 'next-morning' })
    answers.push(JSON.stringify({ rumours: [{ kind: 'rumour', headline: 'Sage is a hero.', truth: 'true', message: 2, quote: 'talking about the rescue' }] }))
    await memory.listenForRumours(id)
    memory.repo.approve(memory.repo.listProposals()[0].id)
    chat.repo.deleteConversation(id)
    chat.repo.purgeConversation(id)
    expect(count('SELECT COUNT(*) AS n FROM chat_clock')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM rumours')).toBe(0)
  })

  it('a rewind puts the clock back and fades newer rumours', () => {
    clocks.saveConfig(REAL)
    const { id } = makeChat()
    const checkpoints = new CheckpointRepository(db)
    const cpId = checkpoints.save(id, 'Before')
    clocks.move(id, { kind: 'skip', days: 3 })
    const added = rumours.add({ kind: 'rumour', headline: 'A ghost ship was seen.', details: '', heardAt: '', truth: 'false', conversationId: id })
    const preview = checkpoints.preview(cpId)
    expect(preview.changes.map((c) => c.kind)).toEqual(expect.arrayContaining(['Clock', 'Rumour']))
    checkpoints.rewind(cpId)
    expect(clocks.now(id).day).toBe(realDay(2018, 6, 4))
    expect(rumours.get(added.id).status).toBe('faded')
  })
})

describe('maps', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])

  function repo() {
    return new MapRepository({ getDb: db, getUniverseId: () => universes.openUniverseId ?? '', getFolder: () => universes.requireOpenFolder() })
  }

  it('adds maps, pins places, opens inner maps and finds where the story is', async () => {
    const maps = repo()
    const world = await maps.add({ name: 'The coast', data: PNG, fileName: 'coast.png', width: 1000, height: 600, locationId: null })
    const town = await maps.add({ name: 'Saltmere', data: PNG, fileName: 'town.png', width: 800, height: 800, locationId: 'town' })
    maps.pin(world.id, 'town', 0.4, 0.5)
    maps.pin(town.id, 'inn', 2, -1)
    const view = maps.all()
    const coast = view.maps.find((m) => m.id === world.id)!
    expect(coast.pins[0]).toMatchObject({ name: 'Saltmere', x: 0.4, y: 0.5, innerMapId: town.id })
    expect(view.maps.find((m) => m.id === town.id)!.pins[0]).toMatchObject({ x: 1, y: 0, innerMapId: null })
    expect(existsSync(maps.filePath(world.id)!)).toBe(true)

    const { id } = makeChat()
    const where = maps.storyWhere(id, chat.repo.getConversation(id).messages.map((m) => m.content))
    expect(where).toEqual({ conversationId: id, locationId: 'inn', chain: ['inn', 'town'] })

    let trashed = ''
    await maps.delete(town.id, async (p) => void (trashed = p))
    expect(trashed).toContain(town.id)
    expect(count('SELECT COUNT(*) AS n FROM map_pins')).toBe(1)
    await expect(maps.add({ name: 'x', data: new Uint8Array([1, 2, 3]), fileName: 'x.txt', width: 1, height: 1, locationId: null })).rejects.toThrow()
  })
})

describe('VN backgrounds follow the time of day', () => {
  it('picks a night picture at night, and needs no tint when it does', async () => {
    const { sceneBackground, timedBackground } = await import('../src/shared/sceneBackground')
    const place = { locationId: 'inn', name: 'Rusty Anchor', url: 'day', backgrounds: [{ id: 'd', url: 'day', label: '' }, { id: 'n', url: 'night', label: 'at night' }] }
    const bg = sceneBackground(['We reach the Rusty Anchor.'], [place], null)
    expect(timedBackground(bg, 'late night')).toMatchObject({ url: 'night', matched: true })
    expect(timedBackground(bg, 'morning')).toMatchObject({ url: 'day', matched: false })
    expect(timedBackground(bg, null)).toMatchObject({ url: 'day', matched: false })
    // A pinned picture stays.
    expect(timedBackground(sceneBackground([''], [place], 'd'), 'night')).toMatchObject({ url: 'day', matched: false })
  })
})
