// IPC channel names for the world map, the calendar and the rumour board
// (kept apart from shared/ipc.ts so these features stay in their own files).
export const WORLD_IPC = {
  getMaps: 'maps:get',
  addMap: 'maps:add',
  updateMap: 'maps:update',
  deleteMap: 'maps:delete',
  pinPlace: 'maps:pin',
  unpinPlace: 'maps:unpin',
  storyWhere: 'maps:story-where',

  getCalendar: 'calendar:get',
  saveCalendar: 'calendar:save',
  getClock: 'clock:get',
  moveClock: 'clock:move',

  getRumours: 'rumours:get',
  addRumour: 'rumours:add',
  updateRumour: 'rumours:update',
  setRumourStatus: 'rumours:status',
  purgeRumour: 'rumours:purge',
  listenForRumours: 'rumours:listen'
} as const
