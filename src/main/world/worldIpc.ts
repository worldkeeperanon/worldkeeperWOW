import { shell } from 'electron'
import { WORLD_IPC } from '@shared/worldIpc'
import type { CalendarConfig } from '@shared/calendar'
import type { RumourBoardView, RumourInput } from '@shared/types'
import type { UniverseManager } from '../universes/universeManager'
import type { MemoryService } from '../memory/memoryService'
import { ChatRepository } from '../chat/chatRepository'
import { ClockRepository, type ClockMove } from './clockRepository'
import { RumourRepository } from './rumourRepository'
import type { MapRepository, NewMap } from './mapRepository'

type Handle = <A extends unknown[], T>(channel: string, fn: (...args: A) => Promise<T> | T) => void

/** The world map, the calendar and the rumour board. */
export function registerWorldIpc(handle: Handle, universes: UniverseManager, maps: MapRepository, memory: MemoryService): void {
  const getDb = () => universes.requireOpenDatabase()
  const clocks = new ClockRepository(getDb)
  const rumours = new RumourRepository(getDb)
  const chats = new ChatRepository(getDb)

  handle(WORLD_IPC.getMaps, () => maps.all())
  handle(WORLD_IPC.addMap, (map: NewMap) => maps.add(map))
  handle(WORLD_IPC.updateMap, (id: string, update: { name: string; locationId: string | null }) => maps.update(id, update))
  handle(WORLD_IPC.deleteMap, (id: string) => maps.delete(id, (path) => shell.trashItem(path)))
  handle(WORLD_IPC.pinPlace, (mapId: string, locationId: string, x: number, y: number) => maps.pin(mapId, locationId, x, y))
  handle(WORLD_IPC.unpinPlace, (mapId: string, locationId: string) => maps.unpin(mapId, locationId))
  handle(WORLD_IPC.storyWhere, (conversationId: string) =>
    maps.storyWhere(
      conversationId,
      chats.getConversation(conversationId).messages.map((m) => m.content)
    )
  )

  handle(WORLD_IPC.getCalendar, () => clocks.calendarView())
  handle(WORLD_IPC.saveCalendar, (config: CalendarConfig) => clocks.saveConfig(config))
  handle(WORLD_IPC.getClock, (conversationId: string) => clocks.view(conversationId))
  handle(WORLD_IPC.moveClock, (conversationId: string, move: ClockMove, why?: string) =>
    clocks.move(conversationId, move, typeof why === 'string' ? why : '')
  )

  handle(
    WORLD_IPC.getRumours,
    (): RumourBoardView => ({ rumours: rumours.list(), pending: memory.repo.listProposals().filter((p) => p.kind === 'rumour') })
  )
  handle(WORLD_IPC.addRumour, (input: RumourInput) => rumours.add(input))
  handle(WORLD_IPC.updateRumour, (id: string, input: RumourInput) => rumours.update(id, input))
  handle(WORLD_IPC.setRumourStatus, (id: string, status: 'active' | 'faded') =>
    rumours.setStatus(id, status === 'faded' ? 'faded' : 'active')
  )
  handle(WORLD_IPC.purgeRumour, (id: string) => rumours.purge(id))
  handle(WORLD_IPC.listenForRumours, (conversationId: string) => memory.listenForRumours(conversationId))
}
