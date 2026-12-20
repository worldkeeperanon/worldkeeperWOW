import type { SpotlightChoices, SpotlightView } from '@shared/spotlight'
import type { WorldApi } from './worldApi'
import type { LocalImageInfo, NovelAiAccount, NovelAiGenerateResult, NovelAiJob, NovelAiReadResult, NovelAiSaveOptions } from '@shared/novelai'
import type {
  VersionView,
  InterludeRequest,
  DiaryCharacter,
  DiaryEntryView,
  DiaryRequest,
  RelationshipWebView,
  RecapView,
  CharacterQuickLook,
  BackupEvent,
  BackupOverview,
  BackupRestoreResult,
  BackupRunResult,
  BackupSettings,
  AppInfo,
  MemoryPicksView,
  MemorySearchStatus,
  AppSettings,
  CharacterCard,
  CharacterCardInput,
  ChatStreamEvent,
  ContextEvent,
  ContextStatus,
  ContextSummaryView,
  ConnectionTestResult,
  ConversationSummary,
  ConversationView,
  GenerateRequest,
  ContinueRequest,
  ImpersonateRequest,
  PromptPreview,
  BookmarkView,
  ChapterBreakView,
  ChapterSuggestion,
  StoryExportOptions,
  ImportConfirm,
  ImportPreview,
  ImportResult,
  DeletedPersonaItems,
  CharacterPortrait,
  DeletedWorldImage,
  GalleryView,
  CharacterLora,
  LocationBackgrounds,
  ScenePlace,
  BackgroundPin,
  CgGalleryView,
  CgView,
  NewCg,
  ImageOwner,
  ImageUpload,
  LibraryPersona,
  LibraryPersonaInput,
  PersonaChoice,
  BulkResult,
  DeleteForeverResult,
  MemoryFields,
  MemoryHistoryEntry,
  MemoryKind,
  MemoryProposalView,
  MemoryScanEvent,
  MemoryScanResult,
  MemoryScanStatus,
  WorldMemoryView,
  TimelineView,
  BondAdjustment,
  ChatBondsView,
  ChatCheckpointsView,
  RewindPreview,
  RewindResult,
  NarratorProfile,
  WorldLoreDraft,
  NewConversationInput,
  PlayerUpdate,
  NewUniverseInput,
  OpenUniverseInfo,
  Result,
  SettingsUpdate,
  UniverseSummary,
  UpdateUniverseInput,
  UpdateCheckResult,
  UpdateEvent,
  UpdateStatus
} from '../shared/types'

/** The functions available to the UI as window.worldkeeper. */
export interface WorldkeeperApi extends WorldApi {
  appInfo(): Promise<Result<AppInfo>>
  openDataFolder(): Promise<Result<void>>
  /** A reply finished: blinks the taskbar (or notifies) if you are in another window. True if it did. */
  replyFinished(title: string, preview: string): Promise<Result<boolean>>
  /** Ctrl + / Ctrl − / Ctrl 0 changed the zoom (in percent). */
  onZoomChanged(callback: (percent: number) => void): () => void
  /** "Read aloud" was picked in the right-click menu, with the selected text. */
  onReadAloud(callback: (text: string) => void): () => void

  listUniverses(): Promise<Result<UniverseSummary[]>>
  createUniverse(input: NewUniverseInput): Promise<Result<UniverseSummary>>
  updateUniverse(input: UpdateUniverseInput): Promise<Result<UniverseSummary>>
  deleteUniverse(id: string): Promise<Result<void>>
  openUniverse(id: string): Promise<Result<OpenUniverseInfo>>
  closeUniverse(): Promise<Result<void>>
  getOpenUniverse(): Promise<Result<OpenUniverseInfo | null>>

  getSettings(): Promise<Result<AppSettings>>
  saveSettings(update: SettingsUpdate): Promise<Result<AppSettings>>
  testConnection(baseUrl: string, apiKey?: string): Promise<Result<ConnectionTestResult>>

  listCharacters(): Promise<Result<CharacterCard[]>>
  saveCharacter(input: CharacterCardInput): Promise<Result<CharacterCard>>

  listConversations(): Promise<Result<ConversationSummary[]>>
  createConversation(input: NewConversationInput): Promise<Result<ConversationView>>
  getConversation(id: string): Promise<Result<ConversationView>>
  renameConversation(id: string, title: string): Promise<Result<void>>
  /** Short, Normal or Long replies in this chat. */
  setReplyLength(id: string, length: import('@shared/replyLength').ReplyLength): Promise<Result<ConversationView>>
  /** Your steering note for the narrator in this chat ('' removes it). */
  setDirectorNote(id: string, note: string): Promise<Result<ConversationView>>
  /** Changes your name and character description in one chat. */
  updatePlayer(id: string, update: PlayerUpdate): Promise<Result<ConversationView>>
  /** Your persona library, shared by every universe. */
  listLibraryPersonas(): Promise<Result<LibraryPersona[]>>
  saveLibraryPersona(input: LibraryPersonaInput): Promise<Result<LibraryPersona>>
  /** Removes it from the library. Copies already in universes are kept. */
  deleteLibraryPersona(id: string): Promise<Result<void>>
  /** What a persona picker offers: library personas, with their copies in the open universe. */
  listPersonaChoices(): Promise<Result<PersonaChoice[]>>
  /** Characters in the open universe you could play instead (none with no universe open). */
  listCharacterChoices(): Promise<Result<PersonaChoice[]>>
  /** Changes a persona's copy in the open universe only. */
  updateWorldPersona(id: string, name: string, description: string): Promise<Result<void>>
  /** Makes a persona's copy in this universe a normal character again, played by the narrator. */
  releasePersona(id: string): Promise<Result<void>>
  /** Personas and pictures waiting in Recently deleted. */
  listDeletedPersonaItems(): Promise<Result<DeletedPersonaItems>>
  restoreLibraryPersona(id: string): Promise<Result<LibraryPersona>>
  /** Deletes a persona in Recently deleted forever, with its library pictures. */
  purgeLibraryPersona(id: string): Promise<Result<void>>

  /** Pictures of a library persona or of a character in the open universe. */
  getGallery(owner: ImageOwner): Promise<Result<GalleryView>>
  /** Shows the file picker and adds the chosen pictures; null if you cancel. */
  pickImages(owner: ImageOwner): Promise<Result<GalleryView | null>>
  /** Adds pictures dropped onto the window. */
  addImages(owner: ImageOwner, uploads: ImageUpload[]): Promise<Result<GalleryView>>
  setPortrait(owner: ImageOwner, imageId: string | null): Promise<Result<GalleryView>>
  setImageExpression(owner: ImageOwner, imageId: string, label: string): Promise<Result<GalleryView>>
  setImageOutfit(owner: ImageOwner, imageId: string, outfit: string): Promise<Result<GalleryView>>
  /** Moves a picture to Recently deleted. */
  deleteImage(owner: ImageOwner, imageId: string): Promise<Result<GalleryView>>
  restoreImage(owner: ImageOwner, imageId: string): Promise<Result<GalleryView>>
  purgeImage(owner: ImageOwner, imageId: string): Promise<Result<void>>
  /** Copies library pictures this universe's copy doesn't have yet. Returns how many. */
  copyLibraryImages(characterId: string): Promise<Result<number>>
  /** Characters in the open universe who have a portrait (for chats). */
  listCharacterPortraits(): Promise<Result<CharacterPortrait[]>>
  /** Deleted pictures of characters in the open universe. */
  listDeletedWorldImages(): Promise<Result<DeletedWorldImage[]>>

  // NovelAI pictures (see shared/novelai.ts). The token stays in the main process.
  /** Your NovelAI plan and Anlas. Pass a token to test it before saving; leave it out to use the saved one. */
  novelaiAccount(token?: string): Promise<Result<NovelAiAccount>>
  /** Settings → Pictures → Check connection: models and samplers of a local picture program. */
  localImageInfo(provider: 'local' | 'comfyui', url?: string): Promise<Result<LocalImageInfo>>
  /** Sets (or with null removes) the LoRA a character's or persona's local pictures use. */
  setLora(owner: ImageOwner, lora: CharacterLora | null): Promise<Result<GalleryView>>
  novelaiReadImage(source: { upload: ImageUpload } | { owner: ImageOwner; imageId: string }): Promise<Result<NovelAiReadResult>>
  novelaiCharacterText(owner: ImageOwner): Promise<Result<{ name: string; description: string }>>
  /** Asks the chat AI to write NovelAI tags from the description. Null if stopped. */
  novelaiWriteTags(owner: ImageOwner): Promise<Result<string | null>>
  novelaiGenerate(owner: ImageOwner, job: NovelAiJob, save: NovelAiSaveOptions): Promise<Result<NovelAiGenerateResult>>
  novelaiStop(): Promise<Result<void>>
  novelaiLocationText(locationId: string): Promise<Result<{ name: string; description: string }>>
  /** Asks the chat AI to write background tags from a place's description. Null if stopped. */
  novelaiWriteBackgroundTags(locationId: string): Promise<Result<string | null>>
  novelaiGenerateBackground(
    locationId: string,
    job: NovelAiJob,
    save: { label: string; setMain: boolean }
  ): Promise<Result<{ view: LocationBackgrounds; backgroundId: string; seed: number }>>

  // Scene backgrounds for places (visual novel mode).
  getBackgrounds(locationId: string): Promise<Result<LocationBackgrounds>>
  addBackgrounds(locationId: string, uploads: ImageUpload[]): Promise<Result<LocationBackgrounds>>
  /** Opens the file picker. Null if cancelled. */
  pickBackgrounds(locationId: string): Promise<Result<LocationBackgrounds | null>>
  setMainBackground(locationId: string, id: string): Promise<Result<LocationBackgrounds>>
  setBackgroundLabel(locationId: string, id: string, label: string): Promise<Result<LocationBackgrounds>>
  deleteBackground(locationId: string, id: string): Promise<Result<LocationBackgrounds>>
  restoreBackground(locationId: string, id: string): Promise<Result<LocationBackgrounds>>
  purgeBackground(locationId: string, id: string): Promise<Result<LocationBackgrounds>>
  /** Places in the open universe that have a background. */
  listScenePlaces(): Promise<Result<ScenePlace[]>>
  getBackgroundPin(conversationId: string): Promise<Result<BackgroundPin>>
  setBackgroundPin(conversationId: string, pin: BackgroundPin): Promise<Result<BackgroundPin>>

  // CGs (big story pictures in visual novel mode) and the universe's CG gallery.
  /** "Ask the AI": what is happening and NovelAI tags, from the chat's newest messages. Null if stopped. */
  novelaiWriteCgPrompt(conversationId: string, description: string): Promise<Result<{ description: string; tags: string } | null>>
  /** Who is in the chat's newest messages (characters named there), and who you play. */
  cgSceneNames(conversationId: string): Promise<Result<{ characters: string[]; player: string }>>
  /** Makes a CG picture and returns it WITHOUT saving it. */
  novelaiGenerateCg(job: NovelAiJob): Promise<Result<{ data: Uint8Array; seed: number }>>
  getCgGallery(): Promise<Result<CgGalleryView>>
  /** Keeps a CG you confirmed; a chat given in it starts showing it. */
  addCg(cg: NewCg): Promise<Result<CgView>>
  setCgDescription(id: string, description: string): Promise<Result<CgView>>
  deleteCg(id: string): Promise<Result<CgGalleryView>>
  restoreCg(id: string): Promise<Result<CgGalleryView>>
  purgeCg(id: string): Promise<Result<CgGalleryView>>
  /** The CG a chat is showing, or null. */
  getShownCg(conversationId: string): Promise<Result<CgView | null>>
  /** Shows a CG in a chat, or dismisses it with null. */
  setShownCg(conversationId: string, id: string | null): Promise<Result<CgView | null>>
  /** The narrator of the open universe. */
  getNarrator(): Promise<Result<NarratorProfile>>
  saveNarrator(input: NarratorProfile): Promise<Result<NarratorProfile>>
  /** "Fill in with AI": a draft of the empty World & lore parts (null if stopped). Saves nothing. */
  draftWorldLore(current: NarratorProfile): Promise<Result<WorldLoreDraft | null>>
  stopWorldLoreDraft(): Promise<Result<void>>
  /** Opens a file picker and reads a card or lorebook. null if you cancelled. Saves nothing. */
  previewImport(): Promise<Result<ImportPreview | null>>
  /** Turns the entries you kept into suggestions in Memory review. */
  confirmImport(req: ImportConfirm): Promise<Result<ImportResult>>
  /** Moves a chat to Recently deleted. */
  deleteConversation(id: string): Promise<Result<void>>
  listDeletedConversations(): Promise<Result<ConversationSummary[]>>
  restoreConversation(id: string): Promise<Result<void>>
  /** Permanently deletes a chat that is in Recently deleted. */
  purgeConversation(id: string): Promise<Result<void>>
  /** Adds the user's message after `parentId` (null when the chat is empty). */
  sendMessage(conversationId: string, parentId: string | null, content: string): Promise<Result<ConversationView>>
  /** Saves an edited copy next to the original message. */
  editMessage(conversationId: string, messageId: string, content: string): Promise<Result<ConversationView>>
  /** Permanently deletes a message and the replies after it. */
  deleteMessage(conversationId: string, messageId: string): Promise<Result<ConversationView>>
  selectBranch(conversationId: string, messageId: string): Promise<Result<ConversationView>>
  /** Resolves when the reply is finished and saved. Progress arrives through onChatStream. */
  generateReply(request: GenerateRequest): Promise<Result<ConversationView>>
  stopGeneration(requestId: string): Promise<Result<void>>
  /** Continue: the AI writes more of its reply; saved as a new, longer version. Progress arrives through onChatStream. */
  continueReply(request: ContinueRequest): Promise<Result<ConversationView>>
  /** Impersonate: the AI writes your next message (not saved). Null if stopped early. Progress arrives through onChatStream. */
  impersonate(request: ImpersonateRequest): Promise<Result<string | null>>
  /** Who a speaker name in the story means, for the quick-look card (null if nobody matches). */
  characterQuickLook(conversationId: string, speaker: string): Promise<Result<CharacterQuickLook | null>>
  /** Saves the chat as a story book (html) or text, after asking where. The path, or null if cancelled. */
  exportStory(conversationId: string, options: StoryExportOptions): Promise<Result<string | null>>
  /** Every version of a message with its text (the versions picker). */
  listVersions(conversationId: string, messageId: string): Promise<Result<VersionView[]>>
  /** The saved "Previously on…" recap of a chat (null if none). */
  savedRecap(conversationId: string): Promise<Result<RecapView | null>>
  /** Writes a new "Previously on…" recap (saved with the chat, never part of the story). Null if stopped. */
  writeRecap(request: { requestId: string; conversationId: string }): Promise<Result<RecapView | null>>
  /** "Meanwhile...": the narrator writes a scene elsewhere, saved as a narrator message. Progress arrives through onChatStream. */
  writeInterlude(request: InterludeRequest): Promise<Result<ConversationView>>
  /** Characters who can keep a diary in this chat, the ones in the story first. */
  diaryCharacters(conversationId: string): Promise<Result<DiaryCharacter[]>>
  /** One character's diary entries in this chat, newest first. */
  diaryEntries(conversationId: string, characterId: string): Promise<Result<DiaryEntryView[]>>
  /** The character writes a new private diary entry (saved; never part of the story). Null if stopped. Progress arrives through onChatStream. */
  writeDiary(request: DiaryRequest): Promise<Result<DiaryEntryView | null>>
  deleteDiaryEntry(conversationId: string, id: string): Promise<Result<void>>
  /** The relationship web of the open universe; chatId = whose bonds with you to show (null = none). */
  getRelationshipWeb(chatId: string | null): Promise<Result<RelationshipWebView>>
  /** VN choices: a few things you could do or say next (nothing is saved). Empty if stopped. Stop with stopGeneration(requestId). */
  suggestChoices(request: { requestId: string; conversationId: string }): Promise<Result<string[]>>
  /** Exactly what the AI would read for its next reply, with sizes. `draft` = your unsent message. */
  previewPrompt(conversationId: string, draft?: string): Promise<Result<PromptPreview>>
  /** The prompt's real size from KoboldCpp's tokenizer, or null if the server can't count. */
  countPromptTokens(conversationId: string, draft?: string): Promise<Result<number | null>>
  /** A chat's bookmarks, in story order. */
  listBookmarks(conversationId: string): Promise<Result<BookmarkView[]>>
  addBookmark(conversationId: string, messageId: string, label?: string): Promise<Result<BookmarkView[]>>
  setBookmarkLabel(conversationId: string, id: string, label: string): Promise<Result<BookmarkView[]>>
  removeBookmark(conversationId: string, id: string): Promise<Result<BookmarkView[]>>
  listChapters(conversationId: string): Promise<Result<ChapterBreakView[]>>
  addChapter(conversationId: string, messageId: string, title?: string, summary?: string): Promise<Result<ChapterBreakView[]>>
  updateChapter(conversationId: string, id: string, changes: { title?: string; summary?: string }): Promise<Result<ChapterBreakView[]>>
  removeChapter(conversationId: string, id: string): Promise<Result<ChapterBreakView[]>>
  suggestChapter(request: { requestId: string; conversationId: string; endMessageId: string }): Promise<Result<ChapterSuggestion | null>>
  /** Listen for streamed reply text. Returns a function that stops listening. */
  onChatStream(callback: (event: ChatStreamEvent) => void): () => void

  // Memory (Milestone 3)
  /** How many messages in a chat have not been read for memories yet. */
  scanStatus(conversationId: string): Promise<Result<MemoryScanStatus>>
  /** Asks the AI to read a chat's new messages and suggest facts. Nothing is saved to the world. */
  scanConversation(conversationId: string): Promise<Result<MemoryScanResult>>
  cancelScan(conversationId: string): Promise<Result<void>>
  /** Suggestions waiting for your review. */
  listProposals(): Promise<Result<MemoryProposalView[]>>
  /** Recently approved or rejected suggestions. */
  listReviewedProposals(): Promise<Result<MemoryProposalView[]>>
  pendingProposalCount(): Promise<Result<number>>
  /** Saves a suggestion to the world, with your edits if given. */
  approveProposal(id: string, fields?: MemoryFields): Promise<Result<MemoryProposalView>>
  rejectProposal(id: string, note?: string): Promise<Result<void>>
  /** Approve all: saves each suggestion it can; the rest stay waiting. */
  approveProposals(ids: string[]): Promise<Result<BulkResult>>
  /** Reject all. */
  rejectProposals(ids: string[]): Promise<Result<BulkResult>>
  getWorldMemory(): Promise<Result<WorldMemoryView>>
  /** Memories you removed (they can be restored). */
  getRemovedMemory(): Promise<Result<WorldMemoryView>>
  /** Removes a memory: hidden and no longer given to the narrator, but kept and restorable. */
  removeMemory(kind: MemoryKind, id: string): Promise<Result<void>>
  restoreMemory(kind: MemoryKind, id: string): Promise<Result<void>>
  /** Remove all: every one goes to the Removed tab and can be restored. */
  removeMemories(items: Array<{ kind: MemoryKind; id: string }>): Promise<Result<BulkResult>>
  restoreMemories(items: Array<{ kind: MemoryKind; id: string }>): Promise<Result<BulkResult>>
  /** Erases removed memories for good (see deleteForever.ts for what is always kept). */
  deleteMemoriesForever(items: Array<{ kind: MemoryKind; id: string }>): Promise<Result<DeleteForeverResult>>

  // World editor
  /** Adds a memory you wrote yourself. It joins the world at once. Returns its id. */
  addMemory(kind: MemoryKind, fields: MemoryFields): Promise<Result<string>>
  /** Changes a memory. The old version is kept in its history. Returns the memory's id afterwards. */
  editMemory(kind: MemoryKind, id: string, fields: MemoryFields): Promise<Result<string>>
  /** A memory's current values, for the edit form. */
  getMemoryFields(kind: MemoryKind, id: string): Promise<Result<MemoryFields>>
  /** Every saved version of a memory, newest first. */
  getMemoryHistory(kind: MemoryKind, id: string): Promise<Result<MemoryHistoryEntry[]>>
  /** Events and world-state changes in story order. */
  getTimeline(): Promise<Result<TimelineView>>
  /** Moves an event one place earlier or later in the story. */
  moveEvent(id: string, direction: 'earlier' | 'later'): Promise<Result<void>>
  /** How each character feels about you in one chat (the relationship tracker). */
  getChatBonds(conversationId: string): Promise<Result<ChatBondsView>>
  getSpotlight(conversationId: string): Promise<Result<SpotlightView>>
  setSpotlight(conversationId: string, choices: SpotlightChoices): Promise<Result<SpotlightView>>
  /** Sets a bond yourself. It is saved straight away, with the old values kept in its history. */
  adjustBond(conversationId: string, characterId: string, adjustment: BondAdjustment): Promise<Result<void>>
  /** A chat's routes and checkpoints. */
  getCheckpoints(conversationId: string, showHidden?: boolean): Promise<Result<ChatCheckpointsView>>
  /** Saves the world as it is now, at the message on screen. Returns the checkpoint's id. */
  saveCheckpoint(conversationId: string, label: string): Promise<Result<string>>
  /** What going back to a checkpoint would change. Changes nothing. */
  previewRewind(checkpointId: string): Promise<Result<RewindPreview>>
  /** Puts the chat and the world back to a checkpoint. Where you were is saved first. */
  rewindToCheckpoint(checkpointId: string): Promise<Result<RewindResult>>
  /** Starts a new "what if" route from a checkpoint. */
  startRoute(checkpointId: string, name: string): Promise<Result<RewindResult>>
  /** What switching to a route would change. */
  previewRouteSwitch(routeId: string): Promise<Result<RewindPreview>>
  /** Switches to another route, as you left it. */
  switchRoute(routeId: string): Promise<Result<RewindResult>>
  renameRoute(routeId: string, name: string): Promise<Result<void>>
  /** Remove a checkpoint from the list, or bring it back. Nothing is deleted. */
  setCheckpointHidden(checkpointId: string, hidden: boolean): Promise<Result<void>>
  /** Scan progress, including automatic scans. Returns a function that stops listening. */
  onMemoryScan(callback: (event: MemoryScanEvent) => void): () => void

  /** How full the context is for the branch on screen, and the summary in use. */
  contextStatus(conversationId: string): Promise<Result<ContextStatus>>
  /** Refresh context now: update the "Story so far" summary. The chat is not changed. */
  refreshContext(conversationId: string): Promise<Result<ContextSummaryView>>
  /** Cancel (or skip) a refresh that is running. */
  cancelContextRefresh(conversationId: string): Promise<Result<void>>
  /** Every summary version of a chat, newest first. */
  listContextSummaries(conversationId: string): Promise<Result<ContextSummaryView[]>>
  /** Saves your edit of a summary as a new version. */
  editContextSummary(conversationId: string, summaryId: string, text: string): Promise<Result<ContextSummaryView>>
  /** Refresh progress, including automatic refreshes. Returns a function that stops listening. */
  onContextEvent(callback: (event: ContextEvent) => void): () => void

  updateStatus(): Promise<Result<UpdateStatus>>
  checkForUpdates(): Promise<Result<UpdateCheckResult>>
  /** Opens a folder picker; null when cancelled. */
  pickUpdateFolder(): Promise<Result<UpdateStatus | null>>
  runUpdate(): Promise<Result<void>>
  cancelUpdate(): Promise<Result<void>>
  onUpdateEvent(callback: (event: UpdateEvent) => void): () => void

  // Smarter memory search
  /** How memory search is doing: the model download, problems, how many memories are ready. */
  memorySearchStatus(): Promise<Result<MemorySearchStatus>>
  /** Downloads the built-in meaning-search model (about 34 MB), if it isn't there yet. */
  downloadSearchModel(): Promise<Result<MemorySearchStatus>>
  /** Which memories the narrator was given for a chat's newest reply (null if none since the app started). */
  memoryPicks(conversationId: string): Promise<Result<MemoryPicksView | null>>
  /** Changes to the memory search status. Returns a function that stops listening. */
  onSearchStatus(callback: (status: MemorySearchStatus) => void): () => void

  // Backups (Settings → Backups)
  backupOverview(): Promise<Result<BackupOverview>>
  saveBackupSettings(update: Partial<BackupSettings>): Promise<Result<BackupSettings>>
  /** Opens a folder picker; null when cancelled. */
  pickBackupFolder(): Promise<Result<BackupSettings | null>>
  openBackupFolder(): Promise<Result<void>>
  /** One universe, or (without an id) every universe and your personas. */
  backupNow(universeId?: string): Promise<Result<BackupRunResult>>
  /** Puts a backup back (after a "Before restore" backup). target is a universe id or 'library'. */
  restoreBackup(target: string, backupId: string): Promise<Result<BackupRestoreResult>>
  /** Makes a new universe from a backup. */
  restoreBackupAsCopy(target: string, backupId: string): Promise<Result<BackupRestoreResult>>
  deleteBackup(target: string, backupId: string): Promise<Result<void>>
  onBackupEvent(callback: (event: BackupEvent) => void): () => void
}

declare global {
  interface Window {
    worldkeeper: WorldkeeperApi
  }
}
