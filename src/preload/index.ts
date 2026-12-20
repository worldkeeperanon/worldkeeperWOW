import { contextBridge, ipcRenderer } from 'electron'
import { IPC, IPC_EVENTS } from '@shared/ipc'
import type { BackupEvent, ChatStreamEvent, ContextEvent, MemoryScanEvent, MemorySearchStatus, UpdateEvent } from '@shared/types'
import type { WorldkeeperApi } from './api'
import { worldApi } from './worldApi'

// The preload script is the bridge between the UI and the main process.
// It exposes exactly these functions as window.worldkeeper, and nothing else.
const api: WorldkeeperApi = {
  ...worldApi,
  appInfo: () => ipcRenderer.invoke(IPC.appInfo),
  openDataFolder: () => ipcRenderer.invoke(IPC.openDataFolder),
  replyFinished: (title, preview) => ipcRenderer.invoke(IPC.replyFinished, title, preview),
  onZoomChanged: (callback) => {
    const listener = (_event: unknown, percent: number) => callback(percent)
    ipcRenderer.on(IPC_EVENTS.zoomChanged, listener)
    return () => ipcRenderer.removeListener(IPC_EVENTS.zoomChanged, listener)
  },
  onReadAloud: (callback) => {
    const listener = (_event: unknown, text: string) => callback(text)
    ipcRenderer.on(IPC_EVENTS.readAloud, listener)
    return () => ipcRenderer.removeListener(IPC_EVENTS.readAloud, listener)
  },

  listUniverses: () => ipcRenderer.invoke(IPC.listUniverses),
  createUniverse: (input) => ipcRenderer.invoke(IPC.createUniverse, input),
  updateUniverse: (input) => ipcRenderer.invoke(IPC.updateUniverse, input),
  deleteUniverse: (id) => ipcRenderer.invoke(IPC.deleteUniverse, id),
  openUniverse: (id) => ipcRenderer.invoke(IPC.openUniverse, id),
  closeUniverse: () => ipcRenderer.invoke(IPC.closeUniverse),
  getOpenUniverse: () => ipcRenderer.invoke(IPC.getOpenUniverse),

  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  saveSettings: (update) => ipcRenderer.invoke(IPC.saveSettings, update),
  testConnection: (baseUrl, apiKey) => ipcRenderer.invoke(IPC.testConnection, baseUrl, apiKey),

  listCharacters: () => ipcRenderer.invoke(IPC.listCharacters),
  saveCharacter: (input) => ipcRenderer.invoke(IPC.saveCharacter, input),

  listConversations: () => ipcRenderer.invoke(IPC.listConversations),
  createConversation: (input) => ipcRenderer.invoke(IPC.createConversation, input),
  getConversation: (id) => ipcRenderer.invoke(IPC.getConversation, id),
  renameConversation: (id, title) => ipcRenderer.invoke(IPC.renameConversation, id, title),
  setReplyLength: (id, length) => ipcRenderer.invoke(IPC.setReplyLength, id, length),
  setDirectorNote: (id, note) => ipcRenderer.invoke(IPC.setDirectorNote, id, note),
  updatePlayer: (id, update) => ipcRenderer.invoke(IPC.updatePlayer, id, update),
  listLibraryPersonas: () => ipcRenderer.invoke(IPC.listLibraryPersonas),
  saveLibraryPersona: (input) => ipcRenderer.invoke(IPC.saveLibraryPersona, input),
  deleteLibraryPersona: (id) => ipcRenderer.invoke(IPC.deleteLibraryPersona, id),
  listPersonaChoices: () => ipcRenderer.invoke(IPC.listPersonaChoices),
  listCharacterChoices: () => ipcRenderer.invoke(IPC.listCharacterChoices),
  updateWorldPersona: (id, name, description) => ipcRenderer.invoke(IPC.updateWorldPersona, id, name, description),
  releasePersona: (id) => ipcRenderer.invoke(IPC.releasePersona, id),
  listDeletedPersonaItems: () => ipcRenderer.invoke(IPC.listDeletedPersonaItems),
  restoreLibraryPersona: (id) => ipcRenderer.invoke(IPC.restoreLibraryPersona, id),
  purgeLibraryPersona: (id) => ipcRenderer.invoke(IPC.purgeLibraryPersona, id),
  getGallery: (owner) => ipcRenderer.invoke(IPC.getGallery, owner),
  pickImages: (owner) => ipcRenderer.invoke(IPC.pickImages, owner),
  addImages: (owner, uploads) => ipcRenderer.invoke(IPC.addImages, owner, uploads),
  setPortrait: (owner, imageId) => ipcRenderer.invoke(IPC.setPortrait, owner, imageId),
  setImageExpression: (owner, imageId, label) => ipcRenderer.invoke(IPC.setImageExpression, owner, imageId, label),
  setImageOutfit: (owner, imageId, outfit) => ipcRenderer.invoke(IPC.setImageOutfit, owner, imageId, outfit),
  deleteImage: (owner, imageId) => ipcRenderer.invoke(IPC.deleteImage, owner, imageId),
  restoreImage: (owner, imageId) => ipcRenderer.invoke(IPC.restoreImage, owner, imageId),
  purgeImage: (owner, imageId) => ipcRenderer.invoke(IPC.purgeImage, owner, imageId),
  copyLibraryImages: (characterId) => ipcRenderer.invoke(IPC.copyLibraryImages, characterId),
  listCharacterPortraits: () => ipcRenderer.invoke(IPC.listCharacterPortraits),
  listDeletedWorldImages: () => ipcRenderer.invoke(IPC.listDeletedWorldImages),
  novelaiAccount: (token) => ipcRenderer.invoke(IPC.novelaiAccount, token),
  localImageInfo: (provider, url) => ipcRenderer.invoke(IPC.localImageInfo, provider, url),
  setLora: (owner, lora) => ipcRenderer.invoke(IPC.setLora, owner, lora),
  novelaiReadImage: (source) => ipcRenderer.invoke(IPC.novelaiReadImage, source),
  novelaiCharacterText: (owner) => ipcRenderer.invoke(IPC.novelaiCharacterText, owner),
  novelaiWriteTags: (owner) => ipcRenderer.invoke(IPC.novelaiWriteTags, owner),
  novelaiGenerate: (owner, job, save) => ipcRenderer.invoke(IPC.novelaiGenerate, owner, job, save),
  novelaiStop: () => ipcRenderer.invoke(IPC.novelaiStop),
  novelaiLocationText: (locationId) => ipcRenderer.invoke(IPC.novelaiLocationText, locationId),
  novelaiWriteBackgroundTags: (locationId) => ipcRenderer.invoke(IPC.novelaiWriteBackgroundTags, locationId),
  novelaiGenerateBackground: (locationId, job, save) => ipcRenderer.invoke(IPC.novelaiGenerateBackground, locationId, job, save),

  getBackgrounds: (locationId) => ipcRenderer.invoke(IPC.getBackgrounds, locationId),
  addBackgrounds: (locationId, uploads) => ipcRenderer.invoke(IPC.addBackgrounds, locationId, uploads),
  pickBackgrounds: (locationId) => ipcRenderer.invoke(IPC.pickBackgrounds, locationId),
  setMainBackground: (locationId, id) => ipcRenderer.invoke(IPC.setMainBackground, locationId, id),
  setBackgroundLabel: (locationId, id, label) => ipcRenderer.invoke(IPC.setBackgroundLabel, locationId, id, label),
  deleteBackground: (locationId, id) => ipcRenderer.invoke(IPC.deleteBackground, locationId, id),
  restoreBackground: (locationId, id) => ipcRenderer.invoke(IPC.restoreBackground, locationId, id),
  purgeBackground: (locationId, id) => ipcRenderer.invoke(IPC.purgeBackground, locationId, id),
  listScenePlaces: () => ipcRenderer.invoke(IPC.listScenePlaces),
  getBackgroundPin: (conversationId) => ipcRenderer.invoke(IPC.getBackgroundPin, conversationId),
  setBackgroundPin: (conversationId, pin) => ipcRenderer.invoke(IPC.setBackgroundPin, conversationId, pin),
  novelaiWriteCgPrompt: (conversationId, description) => ipcRenderer.invoke(IPC.novelaiWriteCgPrompt, conversationId, description),
  cgSceneNames: (conversationId) => ipcRenderer.invoke(IPC.cgSceneNames, conversationId),
  novelaiGenerateCg: (job) => ipcRenderer.invoke(IPC.novelaiGenerateCg, job),
  getCgGallery: () => ipcRenderer.invoke(IPC.getCgGallery),
  addCg: (cg) => ipcRenderer.invoke(IPC.addCg, cg),
  setCgDescription: (id, description) => ipcRenderer.invoke(IPC.setCgDescription, id, description),
  deleteCg: (id) => ipcRenderer.invoke(IPC.deleteCg, id),
  restoreCg: (id) => ipcRenderer.invoke(IPC.restoreCg, id),
  purgeCg: (id) => ipcRenderer.invoke(IPC.purgeCg, id),
  getShownCg: (conversationId) => ipcRenderer.invoke(IPC.getShownCg, conversationId),
  setShownCg: (conversationId, id) => ipcRenderer.invoke(IPC.setShownCg, conversationId, id),
  getNarrator: () => ipcRenderer.invoke(IPC.getNarrator),
  saveNarrator: (input) => ipcRenderer.invoke(IPC.saveNarrator, input),
  draftWorldLore: (current) => ipcRenderer.invoke(IPC.draftWorldLore, current),
  stopWorldLoreDraft: () => ipcRenderer.invoke(IPC.stopWorldLoreDraft),
  previewImport: () => ipcRenderer.invoke(IPC.previewImport),
  confirmImport: (req) => ipcRenderer.invoke(IPC.confirmImport, req),
  deleteConversation: (id) => ipcRenderer.invoke(IPC.deleteConversation, id),
  listDeletedConversations: () => ipcRenderer.invoke(IPC.listDeletedConversations),
  restoreConversation: (id) => ipcRenderer.invoke(IPC.restoreConversation, id),
  purgeConversation: (id) => ipcRenderer.invoke(IPC.purgeConversation, id),
  sendMessage: (conversationId, parentId, content) =>
    ipcRenderer.invoke(IPC.sendMessage, conversationId, parentId, content),
  editMessage: (conversationId, messageId, content) =>
    ipcRenderer.invoke(IPC.editMessage, conversationId, messageId, content),
  deleteMessage: (conversationId, messageId) => ipcRenderer.invoke(IPC.deleteMessage, conversationId, messageId),
  selectBranch: (conversationId, messageId) => ipcRenderer.invoke(IPC.selectBranch, conversationId, messageId),
  generateReply: (request) => ipcRenderer.invoke(IPC.generateReply, request),
  stopGeneration: (requestId) => ipcRenderer.invoke(IPC.stopGeneration, requestId),
  continueReply: (request) => ipcRenderer.invoke(IPC.continueReply, request),
  impersonate: (request) => ipcRenderer.invoke(IPC.impersonate, request),
  characterQuickLook: (conversationId, speaker) => ipcRenderer.invoke(IPC.characterQuickLook, conversationId, speaker),
  exportStory: (conversationId, options) => ipcRenderer.invoke(IPC.exportStory, conversationId, options),
  listVersions: (conversationId, messageId) => ipcRenderer.invoke(IPC.listVersions, conversationId, messageId),
  savedRecap: (conversationId) => ipcRenderer.invoke(IPC.savedRecap, conversationId),
  writeRecap: (request) => ipcRenderer.invoke(IPC.writeRecap, request),
  writeInterlude: (request) => ipcRenderer.invoke(IPC.writeInterlude, request),
  diaryCharacters: (conversationId) => ipcRenderer.invoke(IPC.diaryCharacters, conversationId),
  diaryEntries: (conversationId, characterId) => ipcRenderer.invoke(IPC.diaryEntries, conversationId, characterId),
  writeDiary: (request) => ipcRenderer.invoke(IPC.writeDiary, request),
  deleteDiaryEntry: (conversationId, id) => ipcRenderer.invoke(IPC.deleteDiaryEntry, conversationId, id),
  getRelationshipWeb: (chatId) => ipcRenderer.invoke(IPC.getRelationshipWeb, chatId),
  suggestChoices: (request) => ipcRenderer.invoke(IPC.suggestChoices, request),
  previewPrompt: (conversationId, draft) => ipcRenderer.invoke(IPC.previewPrompt, conversationId, draft),
  countPromptTokens: (conversationId, draft) => ipcRenderer.invoke(IPC.countPromptTokens, conversationId, draft),
  listBookmarks: (conversationId) => ipcRenderer.invoke(IPC.listBookmarks, conversationId),
  addBookmark: (conversationId, messageId, label) => ipcRenderer.invoke(IPC.addBookmark, conversationId, messageId, label),
  setBookmarkLabel: (conversationId, id, label) => ipcRenderer.invoke(IPC.setBookmarkLabel, conversationId, id, label),
  removeBookmark: (conversationId, id) => ipcRenderer.invoke(IPC.removeBookmark, conversationId, id),
  listChapters: (conversationId) => ipcRenderer.invoke(IPC.listChapters, conversationId),
  addChapter: (conversationId, messageId, title, summary) => ipcRenderer.invoke(IPC.addChapter, conversationId, messageId, title, summary),
  updateChapter: (conversationId, id, changes) => ipcRenderer.invoke(IPC.updateChapter, conversationId, id, changes),
  removeChapter: (conversationId, id) => ipcRenderer.invoke(IPC.removeChapter, conversationId, id),
  suggestChapter: (request) => ipcRenderer.invoke(IPC.suggestChapter, request),
  onChatStream: (callback) => {
    // Only the event data is passed on, never Electron's own event object.
    const listener = (_event: unknown, data: ChatStreamEvent) => callback(data)
    ipcRenderer.on(IPC_EVENTS.chatStream, listener)
    return () => ipcRenderer.removeListener(IPC_EVENTS.chatStream, listener)
  },

  scanStatus: (conversationId) => ipcRenderer.invoke(IPC.scanStatus, conversationId),
  scanConversation: (conversationId) => ipcRenderer.invoke(IPC.scanConversation, conversationId),
  cancelScan: (conversationId) => ipcRenderer.invoke(IPC.cancelScan, conversationId),
  listProposals: () => ipcRenderer.invoke(IPC.listProposals),
  listReviewedProposals: () => ipcRenderer.invoke(IPC.listReviewedProposals),
  pendingProposalCount: () => ipcRenderer.invoke(IPC.pendingProposalCount),
  approveProposal: (id, fields) => ipcRenderer.invoke(IPC.approveProposal, id, fields),
  rejectProposal: (id, note) => ipcRenderer.invoke(IPC.rejectProposal, id, note),
  approveProposals: (ids) => ipcRenderer.invoke(IPC.approveProposals, ids),
  rejectProposals: (ids) => ipcRenderer.invoke(IPC.rejectProposals, ids),
  getWorldMemory: () => ipcRenderer.invoke(IPC.getWorldMemory),
  getRemovedMemory: () => ipcRenderer.invoke(IPC.getRemovedMemory),
  removeMemory: (kind, id) => ipcRenderer.invoke(IPC.removeMemory, kind, id),
  restoreMemory: (kind, id) => ipcRenderer.invoke(IPC.restoreMemory, kind, id),
  removeMemories: (items) => ipcRenderer.invoke(IPC.removeMemories, items),
  restoreMemories: (items) => ipcRenderer.invoke(IPC.restoreMemories, items),
  deleteMemoriesForever: (items) => ipcRenderer.invoke(IPC.deleteMemoriesForever, items),
  addMemory: (kind, fields) => ipcRenderer.invoke(IPC.addMemory, kind, fields),
  editMemory: (kind, id, fields) => ipcRenderer.invoke(IPC.editMemory, kind, id, fields),
  getMemoryFields: (kind, id) => ipcRenderer.invoke(IPC.getMemoryFields, kind, id),
  getMemoryHistory: (kind, id) => ipcRenderer.invoke(IPC.getMemoryHistory, kind, id),
  getTimeline: () => ipcRenderer.invoke(IPC.getTimeline),
  moveEvent: (id, direction) => ipcRenderer.invoke(IPC.moveEvent, id, direction),
  getChatBonds: (conversationId) => ipcRenderer.invoke(IPC.getChatBonds, conversationId),
  getSpotlight: (conversationId) => ipcRenderer.invoke(IPC.getSpotlight, conversationId),
  setSpotlight: (conversationId, choices) => ipcRenderer.invoke(IPC.setSpotlight, conversationId, choices),
  adjustBond: (conversationId, characterId, adjustment) =>
    ipcRenderer.invoke(IPC.adjustBond, conversationId, characterId, adjustment),
  getCheckpoints: (conversationId, showHidden) => ipcRenderer.invoke(IPC.getCheckpoints, conversationId, showHidden),
  saveCheckpoint: (conversationId, label) => ipcRenderer.invoke(IPC.saveCheckpoint, conversationId, label),
  previewRewind: (checkpointId) => ipcRenderer.invoke(IPC.previewRewind, checkpointId),
  rewindToCheckpoint: (checkpointId) => ipcRenderer.invoke(IPC.rewindToCheckpoint, checkpointId),
  startRoute: (checkpointId, name) => ipcRenderer.invoke(IPC.startRoute, checkpointId, name),
  previewRouteSwitch: (routeId) => ipcRenderer.invoke(IPC.previewRouteSwitch, routeId),
  switchRoute: (routeId) => ipcRenderer.invoke(IPC.switchRoute, routeId),
  renameRoute: (routeId, name) => ipcRenderer.invoke(IPC.renameRoute, routeId, name),
  setCheckpointHidden: (checkpointId, hidden) => ipcRenderer.invoke(IPC.setCheckpointHidden, checkpointId, hidden),
  onMemoryScan: (callback) => {
    const listener = (_event: unknown, data: MemoryScanEvent) => callback(data)
    ipcRenderer.on(IPC_EVENTS.memoryScan, listener)
    return () => ipcRenderer.removeListener(IPC_EVENTS.memoryScan, listener)
  },

  contextStatus: (conversationId) => ipcRenderer.invoke(IPC.contextStatus, conversationId),
  refreshContext: (conversationId) => ipcRenderer.invoke(IPC.refreshContext, conversationId),
  cancelContextRefresh: (conversationId) => ipcRenderer.invoke(IPC.cancelContextRefresh, conversationId),
  listContextSummaries: (conversationId) => ipcRenderer.invoke(IPC.listContextSummaries, conversationId),
  editContextSummary: (conversationId, summaryId, text) =>
    ipcRenderer.invoke(IPC.editContextSummary, conversationId, summaryId, text),
  onContextEvent: (callback) => {
    const listener = (_event: unknown, data: ContextEvent) => callback(data)
    ipcRenderer.on(IPC_EVENTS.contextEvent, listener)
    return () => ipcRenderer.removeListener(IPC_EVENTS.contextEvent, listener)
  },

  updateStatus: () => ipcRenderer.invoke(IPC.updateStatus),
  checkForUpdates: () => ipcRenderer.invoke(IPC.checkForUpdates),
  pickUpdateFolder: () => ipcRenderer.invoke(IPC.pickUpdateFolder),
  runUpdate: () => ipcRenderer.invoke(IPC.runUpdate),
  cancelUpdate: () => ipcRenderer.invoke(IPC.cancelUpdate),
  onUpdateEvent: (callback) => {
    const listener = (_event: unknown, data: UpdateEvent) => callback(data)
    ipcRenderer.on(IPC_EVENTS.updateEvent, listener)
    return () => ipcRenderer.removeListener(IPC_EVENTS.updateEvent, listener)
  },

  memorySearchStatus: () => ipcRenderer.invoke(IPC.memorySearchStatus),
  downloadSearchModel: () => ipcRenderer.invoke(IPC.downloadSearchModel),
  memoryPicks: (conversationId) => ipcRenderer.invoke(IPC.memoryPicks, conversationId),
  onSearchStatus: (callback) => {
    const listener = (_event: unknown, data: MemorySearchStatus) => callback(data)
    ipcRenderer.on(IPC_EVENTS.searchStatus, listener)
    return () => ipcRenderer.removeListener(IPC_EVENTS.searchStatus, listener)
  },

  backupOverview: () => ipcRenderer.invoke(IPC.backupOverview),
  saveBackupSettings: (update) => ipcRenderer.invoke(IPC.saveBackupSettings, update),
  pickBackupFolder: () => ipcRenderer.invoke(IPC.pickBackupFolder),
  openBackupFolder: () => ipcRenderer.invoke(IPC.openBackupFolder),
  backupNow: (universeId) => ipcRenderer.invoke(IPC.backupNow, universeId),
  restoreBackup: (target, backupId) => ipcRenderer.invoke(IPC.restoreBackup, target, backupId),
  restoreBackupAsCopy: (target, backupId) => ipcRenderer.invoke(IPC.restoreBackupAsCopy, target, backupId),
  deleteBackup: (target, backupId) => ipcRenderer.invoke(IPC.deleteBackup, target, backupId),
  onBackupEvent: (callback) => {
    const listener = (_event: unknown, data: BackupEvent) => callback(data)
    ipcRenderer.on(IPC_EVENTS.backupEvent, listener)
    return () => ipcRenderer.removeListener(IPC_EVENTS.backupEvent, listener)
  }
}

contextBridge.exposeInMainWorld('worldkeeper', api)
