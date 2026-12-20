import { ipcRenderer } from 'electron'
import { WORLD_IPC } from '@shared/worldIpc'
import type { CalendarConfig } from '@shared/calendar'
import type {
  CalendarView,
  ChatClockView,
  Result,
  RumourBoardView,
  RumourInput,
  RumourView,
  StoryWhere,
  WorldMapsView
} from '@shared/types'

export type ClockMoveInput =
  | { kind: 'later' }
  | { kind: 'next-morning' }
  | { kind: 'skip'; days: number; timeOfDay?: string | null }
  | { kind: 'set'; day: number; timeOfDay: string }

export interface NewMapInput {
  name: string
  data: Uint8Array
  fileName: string
  width: number
  height: number
  locationId: string | null
}

/** The world map, the calendar and the rumour board (see src/main/world/). */
export interface WorldApi {
  getMaps(): Promise<Result<WorldMapsView>>
  addMap(map: NewMapInput): Promise<Result<{ view: WorldMapsView; id: string }>>
  updateMap(id: string, update: { name: string; locationId: string | null }): Promise<Result<WorldMapsView>>
  /** Removes a map and its pins; the picture goes to the Recycle Bin. */
  deleteMap(id: string): Promise<Result<WorldMapsView>>
  pinPlace(mapId: string, locationId: string, x: number, y: number): Promise<Result<WorldMapsView>>
  unpinPlace(mapId: string, locationId: string): Promise<Result<WorldMapsView>>
  /** Where a chat's story is now (the place it named last). */
  storyWhere(conversationId: string): Promise<Result<StoryWhere>>

  getCalendar(): Promise<Result<CalendarView>>
  saveCalendar(config: CalendarConfig): Promise<Result<CalendarConfig>>
  getClock(conversationId: string): Promise<Result<ChatClockView>>
  moveClock(conversationId: string, move: ClockMoveInput, why?: string): Promise<Result<ChatClockView>>

  getRumours(): Promise<Result<RumourBoardView>>
  addRumour(input: RumourInput): Promise<Result<RumourView>>
  updateRumour(id: string, input: RumourInput): Promise<Result<RumourView>>
  setRumourStatus(id: string, status: 'active' | 'faded'): Promise<Result<RumourView>>
  purgeRumour(id: string): Promise<Result<void>>
  /** Asks the AI for new rumours about a chat; they arrive as suggestions to keep or throw away. */
  listenForRumours(conversationId: string): Promise<Result<{ created: number; dropped: number }>>
}

export const worldApi: WorldApi = {
  getMaps: () => ipcRenderer.invoke(WORLD_IPC.getMaps),
  addMap: (map) => ipcRenderer.invoke(WORLD_IPC.addMap, map),
  updateMap: (id, update) => ipcRenderer.invoke(WORLD_IPC.updateMap, id, update),
  deleteMap: (id) => ipcRenderer.invoke(WORLD_IPC.deleteMap, id),
  pinPlace: (mapId, locationId, x, y) => ipcRenderer.invoke(WORLD_IPC.pinPlace, mapId, locationId, x, y),
  unpinPlace: (mapId, locationId) => ipcRenderer.invoke(WORLD_IPC.unpinPlace, mapId, locationId),
  storyWhere: (conversationId) => ipcRenderer.invoke(WORLD_IPC.storyWhere, conversationId),

  getCalendar: () => ipcRenderer.invoke(WORLD_IPC.getCalendar),
  saveCalendar: (config) => ipcRenderer.invoke(WORLD_IPC.saveCalendar, config),
  getClock: (conversationId) => ipcRenderer.invoke(WORLD_IPC.getClock, conversationId),
  moveClock: (conversationId, move, why) => ipcRenderer.invoke(WORLD_IPC.moveClock, conversationId, move, why),

  getRumours: () => ipcRenderer.invoke(WORLD_IPC.getRumours),
  addRumour: (input) => ipcRenderer.invoke(WORLD_IPC.addRumour, input),
  updateRumour: (id, input) => ipcRenderer.invoke(WORLD_IPC.updateRumour, id, input),
  setRumourStatus: (id, status) => ipcRenderer.invoke(WORLD_IPC.setRumourStatus, id, status),
  purgeRumour: (id) => ipcRenderer.invoke(WORLD_IPC.purgeRumour, id),
  listenForRumours: (conversationId) => ipcRenderer.invoke(WORLD_IPC.listenForRumours, conversationId)
}
