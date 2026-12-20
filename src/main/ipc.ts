import { app, BrowserWindow, dialog, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron'
import type { SpotlightChoices } from '@shared/spotlight'
import { IPC, IPC_EVENTS } from '@shared/ipc'
import type {
  BondAdjustment,
  CharacterCardInput,
  ChatStreamEvent,
  ContinueRequest,
  ImpersonateRequest,
  InterludeRequest,
  DiaryRequest,
  GenerateRequest,
  ImageOwner,
  ImageUpload,
  NewCg,
  ImportConfirm,
  LibraryPersonaInput,
  MemoryFields,
  MemoryKind,
  NarratorProfile,
  NewConversationInput,
  PlayerUpdate,
  NewUniverseInput,
  Result,
  SettingsUpdate,
  UpdateUniverseInput
} from '@shared/types'
import type { UniverseManager } from './universes/universeManager'
import type { SettingsStore } from './settings/settingsStore'
import { testConnection } from './ai/connectionTest'
import { dataFolder, universesFolder } from './paths'
import type { ChatService } from './chat/chatService'
import { BookmarkRepository } from './bookmarks/bookmarkRepository'
import { countTokensWithServer } from './ai/tokenCount'
import type { MemoryService } from './memory/memoryService'
import type { ContextService } from './context/contextService'
import type { ImportService } from './import/importService'
import type { PersonaStore } from './personas/personaStore'
import { WorldEditor } from './memory/worldEditor'
import { Timeline } from './memory/timeline'
import { CheckpointRepository } from './checkpoints/checkpointRepository'
import type { ImageService } from './images/imageService'
import type { UpdaterLike } from './updates/updaterLike'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { IMAGE_BATCH_MAX, IMAGE_EXTENSIONS, IMAGE_MAX_BYTES } from '@shared/validation'
import { stat } from 'node:fs/promises'
import type { MemorySearch } from './search/memorySearch'
import type { NovelAiService } from './novelai/novelaiService'
import type { BackgroundRepository } from './images/backgrounds'
import type { CgRepository } from './images/cgs'
import type { NovelAiJob, NovelAiSaveOptions } from '@shared/novelai'
import { cleanLora } from '@shared/lora'
import type { BackupService } from './backups/backupService'
import { registerBackupIpc } from './backups/backupIpc'
import { characterQuickLook } from './chat/quickLook'
import { buildRelationshipWeb } from './memory/relationshipWeb'
import type { ReplyLength } from '@shared/replyLength'
import { buildStoryExport, readExportOptions, safeFileName } from './export/exportService'
import { printHtmlToPdf } from './export/pdf'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Registers a handler and converts any thrown error into { ok: false, error }.
 * That way the UI always gets a readable message instead of a crash.
 */
function handleWithEvent<A extends unknown[], T>(
  channel: string,
  fn: (event: IpcMainInvokeEvent, ...args: A) => Promise<T> | T
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<Result<T>> => {
    try {
      return { ok: true, value: await fn(event, ...(args as A)) }
    } catch (error) {
      console.error(`[${channel}]`, error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}

/** The same, for handlers that do not need to know which window asked. */
export function handle<A extends unknown[], T>(channel: string, fn: (...args: A) => Promise<T> | T): void {
  handleWithEvent<A, T>(channel, (_event, ...args) => fn(...args))
}

export function registerIpc(
  universes: UniverseManager,
  settings: SettingsStore,
  chat: ChatService,
  memory: MemoryService,
  context: ContextService,
  imports: ImportService,
  personas: PersonaStore,
  images: ImageService,
  updater: UpdaterLike,
  search: MemorySearch,
  novelai: NovelAiService,
  backgrounds: BackgroundRepository,
  cgs: CgRepository,
  backups: BackupService
): void {
  // Stop any AI work before the open universe changes.
  const stopAll = () => {
    chat.stopAll()
    context.cancelAll()
    memory.cancelAll()
    imports.clear()
    novelai.stop()
  }

  handle(IPC.appInfo, () => ({
    version: app.getVersion(),
    dataFolder: dataFolder(),
    universesFolder: universesFolder()
  }))
  handle(IPC.openDataFolder, async () => {
    const error = await shell.openPath(universesFolder())
    if (error) throw new Error(error)
  })

  // Settings → Updates (see updates/updater.ts).
  handle(IPC.updateStatus, () => updater.status())
  handle(IPC.checkForUpdates, () => updater.check())
  handleWithEvent(IPC.pickUpdateFolder, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: "Pick the folder that holds Worldkeeper's code",
      defaultPath: updater.status().sourceFolder || undefined,
      properties: ['openDirectory' as const]
    }
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) return null
    return updater.setSourceFolder(picked.filePaths[0])
  })
  handle(IPC.runUpdate, () => {
    if (updater.status().busy) throw new Error('An update is already running.')
    // Runs in the background; progress arrives as update events.
    void updater.update()
  })
  handle(IPC.cancelUpdate, () => updater.cancel())

  handle(IPC.listUniverses, () => universes.list())
  handle(IPC.createUniverse, (input: NewUniverseInput) => universes.create(input))
  handle(IPC.updateUniverse, (input: UpdateUniverseInput) => universes.update(input))
  handle(IPC.deleteUniverse, async (id: string) => {
    if (universes.openUniverseId === id) stopAll()
    // A last backup first, so a deleted universe can always be brought back (Settings → Backups).
    await backups.backupBeforeDelete(id)
    await universes.delete(id)
    if (settings.getLastUniverseId() === id) await settings.setLastUniverseId(null)
  })
  handle(IPC.openUniverse, async (id: string) => {
    stopAll()
    // The universe being left gets an automatic backup if it changed.
    if (universes.openUniverseId !== id) await backups.beforeClose(universes.openUniverseId)
    const info = await universes.open(id)
    await settings.setLastUniverseId(id)
    void backups.onOpened(id)
    // Prepare meaning search for this world's memories while you look around.
    search.indexInBackground()
    return info
  })
  handle(IPC.closeUniverse, async () => {
    stopAll()
    await backups.beforeClose(universes.openUniverseId)
    universes.close()
    await settings.setLastUniverseId(null)
  })
  registerBackupIpc(handle, handleWithEvent, backups, universes, settings, stopAll)
  handle(IPC.getOpenUniverse, () => (universes.openUniverseId ? universes.describeOpen() : null))

  handle(IPC.getSettings, () => settings.get())
  handle(IPC.saveSettings, async (update: SettingsUpdate) => {
    const saved = await settings.update(update)
    if (update.interface?.spellcheck !== undefined) session.defaultSession.setSpellCheckerEnabled(update.interface.spellcheck)
    if (update.memory?.search === 'local') search.models.download().catch(() => {}) // shown in Settings
    if (update.memory?.search || update.memory?.embeddingModel !== undefined) search.indexInBackground()
    return saved
  })
  handle(IPC.memorySearchStatus, () => search.status())
  handle(IPC.downloadSearchModel, async () => {
    await search.models.download()
    search.indexInBackground()
    return search.status()
  })
  handle(IPC.memoryPicks, (conversationId: string) => chat.memoryPicks(conversationId))
  handle(IPC.testConnection, (baseUrl: string, apiKey?: string) =>
    // Use a key typed into the form if given, otherwise the saved one.
    testConnection(baseUrl, apiKey || settings.getApiKey())
  )

  // Chat (Milestone 2). Every call goes through the open universe's database only.
  const repo = chat.repo
  const checkpoints = new CheckpointRepository(() => universes.requireOpenDatabase())
  handle(IPC.listCharacters, () => repo.listCharacters())
  handle(IPC.saveCharacter, (input: CharacterCardInput) => repo.saveCharacter(input))
  handle(IPC.listConversations, () => repo.listConversations())
  handle(IPC.createConversation, (input: NewConversationInput) => {
    const view = repo.createConversation(input)
    // Every new story gets a "Story start" checkpoint, so it can always go back to the beginning.
    checkpoints.saveStart(view.id)
    return view
  })
  handle(IPC.getConversation, (id: string) => repo.getConversation(id))
  handle(IPC.renameConversation, (id: string, title: string) => repo.renameConversation(id, title))
  handle(IPC.setReplyLength, (id: string, length: ReplyLength) => repo.setReplyLength(id, length))
  handle(IPC.setDirectorNote, (id: string, note: string) => repo.setDirectorNote(id, note))
  handle(IPC.updatePlayer, (id: string, update: PlayerUpdate) => repo.updatePlayer(id, update))
  // Personas: the library is app-wide; copies live in each universe's database.
  const libraryWithPortraits = () => personas.list().map((p) => images.withPortrait(p))
  handle(IPC.listLibraryPersonas, () => libraryWithPortraits())
  handle(IPC.saveLibraryPersona, async (input: LibraryPersonaInput) => images.withPortrait(await personas.save(input)))
  // Deleting moves a persona to Recently deleted.
  handle(IPC.deleteLibraryPersona, (id: string) => personas.delete(id))
  handle(IPC.restoreLibraryPersona, async (id: string) => images.withPortrait(await personas.restore(id)))
  handle(IPC.purgeLibraryPersona, (id: string) => images.purgePersona(id))
  handle(IPC.listDeletedPersonaItems, () => images.listDeleted())
  // With no universe open, the library alone.
  handle(IPC.listPersonaChoices, () =>
    universes.openUniverseId
      ? repo.listPersonaChoices(libraryWithPortraits())
      : libraryWithPortraits().map((p) => ({
          worldId: null,
          libraryId: p.id,
          name: p.name,
          description: p.description,
          removed: false,
          portraitUrl: p.portraitUrl ?? null
        }))
  )
  handle(IPC.listCharacterChoices, () => (universes.openUniverseId ? repo.listCharacterChoices(libraryWithPortraits()) : []))

  // Pictures (portraits and galleries). The file picker runs here, so the UI never handles file paths.
  handle(IPC.getGallery, (owner: ImageOwner) => images.gallery(owner))
  handle(IPC.addImages, (owner: ImageOwner, uploads: ImageUpload[]) => images.add(owner, uploads))
  handleWithEvent(IPC.pickImages, async (event, owner: ImageOwner) => {
    const uploads = await pickPictureFiles(event, 'Add pictures')
    return uploads ? images.add(owner, uploads) : null
  })
  handle(IPC.setPortrait, (owner: ImageOwner, imageId: string | null) => images.setPortrait(owner, imageId))
  handle(IPC.setImageExpression, (owner: ImageOwner, imageId: string, label: string) => images.setExpression(owner, imageId, label))
  handle(IPC.setImageOutfit, (owner: ImageOwner, imageId: string, outfit: string) => images.setOutfit(owner, imageId, outfit))
  handle(IPC.deleteImage, (owner: ImageOwner, imageId: string) => images.delete(owner, imageId))
  handle(IPC.restoreImage, (owner: ImageOwner, imageId: string) => images.restore(owner, imageId))
  handle(IPC.purgeImage, (owner: ImageOwner, imageId: string) => images.purge(owner, imageId))
  handle(IPC.copyLibraryImages, (characterId: string) => {
    const row = universes
      .requireOpenDatabase()
      .prepare('SELECT persona_library_id AS lib FROM characters WHERE id = ? AND is_persona = 1')
      .get(characterId) as { lib: string | null } | undefined
    if (!row?.lib || !personas.get(row.lib)) throw new Error('This persona is no longer in your library.')
    return images.copyLibraryToWorld(characterId, row.lib)
  })
  // World characters' pictures: portraits for chats, and World memory's Recently deleted.
  handle(IPC.listCharacterPortraits, () => (universes.openUniverseId ? images.worldPortraits() : []))
  handle(IPC.listDeletedWorldImages, () => images.worldDeleted())

  // NovelAI pictures (see novelai/novelaiService.ts).
  handle(IPC.novelaiAccount, (token?: string) => novelai.account(typeof token === 'string' ? token : undefined))
  handle(IPC.localImageInfo, (provider: string, url?: string) =>
    novelai.localInfo(provider === 'comfyui' ? 'comfyui' : 'local', typeof url === 'string' ? url : undefined)
  )
  handle(IPC.setLora, (owner: ImageOwner, lora: unknown) => images.setLora(owner, cleanLora(lora)))
  handle(IPC.novelaiReadImage, (source: { upload: ImageUpload } | { owner: ImageOwner; imageId: string }) =>
    novelai.readImage(source)
  )
  handle(IPC.novelaiCharacterText, (owner: ImageOwner) => novelai.characterText(owner))
  handle(IPC.novelaiWriteTags, (owner: ImageOwner) => novelai.writeTags(owner))
  handle(IPC.novelaiGenerate, (owner: ImageOwner, job: NovelAiJob, save: NovelAiSaveOptions) =>
    novelai.generate(owner, job, save)
  )
  handle(IPC.novelaiStop, () => novelai.stop())
  handle(IPC.novelaiLocationText, (locationId: string) => backgrounds.locationText(locationId))
  handle(IPC.novelaiWriteBackgroundTags, (locationId: string) => novelai.writeBackgroundTags(locationId))
  handle(IPC.novelaiGenerateBackground, (locationId: string, job: NovelAiJob, save: { label: string; setMain: boolean }) =>
    novelai.generateBackground(locationId, job, save)
  )

  // Scene backgrounds for places (see images/backgrounds.ts).
  handle(IPC.getBackgrounds, (locationId: string) => backgrounds.forLocation(locationId))
  handle(IPC.addBackgrounds, async (locationId: string, uploads: ImageUpload[]) => (await backgrounds.add(locationId, uploads)).view)
  handleWithEvent(IPC.pickBackgrounds, async (event, locationId: string) => {
    const uploads = await pickPictureFiles(event, 'Add backgrounds')
    return uploads ? (await backgrounds.add(locationId, uploads)).view : null
  })
  handle(IPC.setMainBackground, (locationId: string, id: string) => backgrounds.setMain(locationId, id))
  handle(IPC.setBackgroundLabel, (locationId: string, id: string, label: string) => backgrounds.setLabel(locationId, id, label))
  handle(IPC.deleteBackground, (locationId: string, id: string) => backgrounds.delete(locationId, id))
  handle(IPC.restoreBackground, (locationId: string, id: string) => backgrounds.restore(locationId, id))
  handle(IPC.purgeBackground, (locationId: string, id: string) => backgrounds.purge(locationId, id))
  handle(IPC.listScenePlaces, () => (universes.openUniverseId ? backgrounds.scenePlaces() : []))
  handle(IPC.getBackgroundPin, (conversationId: string) => backgrounds.pin(conversationId))
  handle(IPC.setBackgroundPin, (conversationId: string, pin: string | null) => {
    if (pin !== null && typeof pin !== 'string') throw new Error('Unknown background.')
    return backgrounds.setPin(conversationId, pin)
  })
  // CGs and the CG gallery (see images/cgs.ts). A new CG is made and shown first,
  // and only saved when you press "Use this CG".
  handle(IPC.cgSceneNames, (conversationId: string) => novelai.cgSceneNames(conversationId))
  handle(IPC.novelaiWriteCgPrompt, (conversationId: string, description: string) => novelai.writeCgPrompt(conversationId, description))
  handle(IPC.novelaiGenerateCg, (job: NovelAiJob) => novelai.generateCg(job))
  handle(IPC.getCgGallery, () => (universes.openUniverseId ? cgs.gallery() : { cgs: [], deleted: [] }))
  handle(IPC.addCg, (cg: NewCg) => cgs.add(cg))
  handle(IPC.setCgDescription, (id: string, description: string) => cgs.setDescription(id, description))
  handle(IPC.deleteCg, (id: string) => cgs.delete(id))
  handle(IPC.restoreCg, (id: string) => cgs.restore(id))
  handle(IPC.purgeCg, (id: string) => cgs.purge(id))
  handle(IPC.getShownCg, (conversationId: string) => cgs.shown(conversationId))
  handle(IPC.setShownCg, (conversationId: string, id: string | null) => {
    if (id !== null && typeof id !== 'string') throw new Error('Unknown CG.')
    return cgs.setShown(conversationId, id)
  })
  handle(IPC.updateWorldPersona, (id: string, name: string, description: string) => repo.updateWorldPersona(id, name, description))
  handle(IPC.releasePersona, (id: string) => repo.releasePersona(id))
  handle(IPC.getNarrator, () => repo.getNarrator())
  handle(IPC.saveNarrator, (input: NarratorProfile) => repo.saveNarrator(input))
  handle(IPC.draftWorldLore, (current: NarratorProfile) => chat.draftWorldLore(current))
  handle(IPC.stopWorldLoreDraft, () => chat.stopDraft())
  // Import: the main process shows the file picker, so the UI never handles file paths.
  handleWithEvent(IPC.previewImport, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Import a character card or lorebook',
      properties: ['openFile' as const],
      filters: [
        { name: 'Character cards and lorebooks', extensions: ['png', 'json'] },
        { name: 'All files', extensions: ['*'] }
      ]
    }
    const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) return null
    return imports.preview(picked.filePaths[0])
  })
  handle(IPC.confirmImport, (req: ImportConfirm) => imports.confirm(req))
  handle(IPC.deleteConversation, (id: string) => repo.deleteConversation(id))
  handle(IPC.listDeletedConversations, () => repo.listConversations(true))
  handle(IPC.restoreConversation, (id: string) => repo.restoreConversation(id))
  handle(IPC.purgeConversation, (id: string) => repo.purgeConversation(id))
  handle(IPC.sendMessage, (conversationId: string, parentId: string | null, content: string) => {
    if (!content.trim()) throw new Error('Type a message first.')
    repo.addMessage(conversationId, parentId, 'user', content.trim(), null)
    return repo.getConversation(conversationId)
  })
  handle(IPC.editMessage, (conversationId: string, messageId: string, content: string) => {
    repo.editMessage(conversationId, messageId, content.trim())
    return repo.getConversation(conversationId)
  })
  handle(IPC.deleteMessage, (conversationId: string, messageId: string) => {
    repo.deleteMessage(conversationId, messageId)
    return repo.getConversation(conversationId)
  })
  handle(IPC.selectBranch, (conversationId: string, messageId: string) => {
    repo.selectBranch(conversationId, messageId)
    return repo.getConversation(conversationId)
  })
  handleWithEvent(IPC.generateReply, async (event, req: GenerateRequest) => {
    const view = await chat.generate(req, (text) => {
      // Stream progress to the window that asked. It may have closed meanwhile.
      if (!event.sender.isDestroyed())
        event.sender.send(IPC_EVENTS.chatStream, { requestId: req.requestId, text } satisfies ChatStreamEvent)
    })
    // If the context is getting full, this starts a refresh in the background (which
    // reads for memories first). Otherwise an automatic memory scan may start.
    if (!(await context.maybeRollover(req.conversationId))) memory.maybeAutoScan(req.conversationId)
    return view
  })
  handle(IPC.stopGeneration, (requestId: string) => chat.stop(requestId))

  // Continue (the AI writes more of its reply) and Impersonate (it writes your next
  // message into your message box). Both stream like a reply and stop with Stop.
  handleWithEvent(IPC.continueReply, async (event, req: ContinueRequest) => {
    const view = await chat.continueReply(req, (text) => {
      if (!event.sender.isDestroyed())
        event.sender.send(IPC_EVENTS.chatStream, { requestId: req.requestId, text } satisfies ChatStreamEvent)
    })
    if (!(await context.maybeRollover(req.conversationId))) memory.maybeAutoScan(req.conversationId)
    return view
  })
  handleWithEvent(IPC.impersonate, (event, req: ImpersonateRequest) =>
    chat.impersonate(req, (text) => {
      if (!event.sender.isDestroyed())
        event.sender.send(IPC_EVENTS.chatStream, { requestId: req.requestId, text } satisfies ChatStreamEvent)
    })
  )
  // "Meanwhile..." interludes stream like a reply and are saved as narrator messages.
  handleWithEvent(IPC.writeInterlude, async (event, req: InterludeRequest) => {
    const view = await chat.writeInterlude(req, (text) => {
      if (!event.sender.isDestroyed())
        event.sender.send(IPC_EVENTS.chatStream, { requestId: req.requestId, text } satisfies ChatStreamEvent)
    })
    if (!(await context.maybeRollover(req.conversationId))) memory.maybeAutoScan(req.conversationId)
    return view
  })
  // Character diaries: private journal entries, never part of the story.
  handle(IPC.diaryCharacters, (conversationId: string) => {
    const story = repo.getConversation(conversationId).messages.map((m) => m.content).join('\n')
    return chat.diaries.characters(conversationId, story, (id) => images.characterPortraitUrl(id))
  })
  handle(IPC.diaryEntries, (conversationId: string, characterId: string) => chat.diaries.entries(conversationId, characterId))
  handleWithEvent(IPC.writeDiary, (event, req: DiaryRequest) =>
    chat.writeDiary(req, (text) => {
      if (!event.sender.isDestroyed())
        event.sender.send(IPC_EVENTS.chatStream, { requestId: req.requestId, text } satisfies ChatStreamEvent)
    })
  )
  handle(IPC.deleteDiaryEntry, (conversationId: string, id: string) => chat.diaries.remove(conversationId, id))
  // The relationship web (read-only).
  handle(IPC.getRelationshipWeb, (chatId: string | null) =>
    buildRelationshipWeb(universes.requireOpenDatabase(), chatId ?? null, (id) => images.characterPortraitUrl(id))
  )
  handle(IPC.characterQuickLook, (conversationId: string, speaker: string) =>
    characterQuickLook(universes.requireOpenDatabase(), conversationId, String(speaker ?? ''), (id) => images.characterPortraitUrl(id))
  )
  // Story book export: pick where to save, then write the book (web page, PDF, ebook or text) and open it.
  handleWithEvent(IPC.exportStory, async (event, conversationId: string, rawOptions: unknown) => {
    const options = readExportOptions(rawOptions)
    const view = repo.getConversation(conversationId)
    const win = BrowserWindow.fromWebContents(event.sender)
    const kinds = {
      html: { title: 'Save the story book', ext: 'html', filter: 'Story book (web page)' },
      pdf: { title: 'Save the story as a PDF', ext: 'pdf', filter: 'PDF' },
      epub: { title: 'Save the story as an ebook', ext: 'epub', filter: 'Ebook (EPUB)' },
      text: { title: 'Save the story as text', ext: 'txt', filter: 'Text' }
    } as const
    const kind = kinds[options.format]
    const chapter = options.chapter !== null ? ` - Chapter ${options.chapter}` : ''
    const saveOptions = {
      title: kind.title,
      defaultPath: join(app.getPath('documents'), `${safeFileName(view.title)}${chapter}.${kind.ext}`),
      filters: [{ name: kind.filter, extensions: [kind.ext] }]
    }
    const picked = win ? await dialog.showSaveDialog(win, saveOptions) : await dialog.showSaveDialog(saveOptions)
    if (picked.canceled || !picked.filePath) return null
    const content = await buildStoryExport(
      {
        getDb: () => universes.requireOpenDatabase(),
        getFolder: () => universes.requireOpenFolder(),
        universeName: async () => (await universes.describeOpen()).name,
        conversation: (id) => repo.getConversation(id),
        chapters: (id) => chat.chapters.breaks(id),
        bookmarks: (id, visible) => bookmarks.forChat(id, visible),
        cgs: () => cgs.gallery().cgs,
        cgFile: (id) => cgs.filePath(id)
      },
      conversationId,
      options
    )
    if (options.format === 'pdf') await writeFile(picked.filePath, await printHtmlToPdf(String(content)))
    else await writeFile(picked.filePath, content)
    if (options.format === 'text') shell.showItemInFolder(picked.filePath)
    else void shell.openPath(picked.filePath)
    return picked.filePath
  })
  // Chapters: chapter breaks, the chapter window's AI suggestion.
  const chaptersOf = (conversationId: string) =>
    chat.chapters.forChat(conversationId, repo.getConversation(conversationId).messages.map((m) => m.id))
  handle(IPC.listChapters, (conversationId: string) => chaptersOf(conversationId))
  handle(IPC.addChapter, (conversationId: string, messageId: string, title?: string, summary?: string) => {
    chat.chapters.add(conversationId, messageId, String(title ?? ''), String(summary ?? ''))
    return chaptersOf(conversationId)
  })
  handle(IPC.updateChapter, (conversationId: string, id: string, changes: { title?: string; summary?: string }) => {
    chat.chapters.update(id, {
      title: typeof changes?.title === 'string' ? changes.title : undefined,
      summary: typeof changes?.summary === 'string' ? changes.summary : undefined
    })
    return chaptersOf(conversationId)
  })
  handle(IPC.removeChapter, (conversationId: string, id: string) => {
    chat.chapters.remove(id)
    return chaptersOf(conversationId)
  })
  handle(IPC.suggestChapter, (req: { requestId: string; conversationId: string; endMessageId: string }) => chat.suggestChapter(req))
  handle(IPC.listVersions, (conversationId: string, messageId: string) => repo.listVersions(conversationId, messageId))
  handle(IPC.savedRecap, (conversationId: string) => chat.savedRecap(conversationId))
  handle(IPC.writeRecap, (req: { requestId: string; conversationId: string }) => chat.writeRecap(req))
  handle(IPC.suggestChoices, (req: { requestId: string; conversationId: string }) => chat.suggestChoices(req))
  // Prompt preview: what the AI would read next, and (from KoboldCpp) its real size.
  handle(IPC.previewPrompt, (conversationId: string, draft?: string) =>
    chat.previewPrompt(conversationId, typeof draft === 'string' ? draft : '')
  )
  handle(IPC.countPromptTokens, async (conversationId: string, draft?: string) => {
    const preview = await chat.previewPrompt(conversationId, typeof draft === 'string' ? draft : '')
    const { ai } = settings.get()
    return countTokensWithServer(ai.baseUrl, settings.getApiKey(), preview.messages.map((m) => m.content).join('\n\n'))
  })

  // Bookmarks: big moments of a chat to jump back to.
  const bookmarks = new BookmarkRepository(() => universes.requireOpenDatabase())
  const bookmarksOf = (conversationId: string) =>
    bookmarks.forChat(conversationId, repo.getConversation(conversationId).messages.map((m) => m.id))
  handle(IPC.listBookmarks, (conversationId: string) => bookmarksOf(conversationId))
  handle(IPC.addBookmark, (conversationId: string, messageId: string, label?: string) => {
    bookmarks.add(conversationId, messageId, typeof label === 'string' ? label : '')
    return bookmarksOf(conversationId)
  })
  handle(IPC.setBookmarkLabel, (conversationId: string, id: string, label: string) => {
    bookmarks.setLabel(id, String(label ?? ''))
    return bookmarksOf(conversationId)
  })
  handle(IPC.removeBookmark, (conversationId: string, id: string) => {
    bookmarks.remove(id)
    return bookmarksOf(conversationId)
  })

  // Memory (Milestone 3). The AI only ever creates suggestions; approveProposal is
  // the one place where a suggestion becomes part of the world.
  handle(IPC.scanStatus, (conversationId: string) => memory.status(conversationId))
  handle(IPC.scanConversation, (conversationId: string) => memory.scan(conversationId))
  handle(IPC.cancelScan, (conversationId: string) => memory.cancel(conversationId))
  handle(IPC.listProposals, () => memory.repo.listProposals())
  handle(IPC.listReviewedProposals, () => memory.repo.listProposals(true))
  handle(IPC.pendingProposalCount, () => (universes.openUniverseId ? memory.repo.pendingCount() : 0))
  handle(IPC.approveProposal, (id: string, fields?: MemoryFields) => memory.repo.approve(id, fields))
  handle(IPC.rejectProposal, (id: string, note?: string) => memory.repo.reject(id, note))
  handle(IPC.approveProposals, (ids: string[]) => memory.repo.approveMany(ids))
  handle(IPC.rejectProposals, (ids: string[]) => memory.repo.rejectMany(ids))
  handle(IPC.getWorldMemory, () => {
    const view = images.withCharacterPortraits(memory.repo.worldMemory())
    // Each place's main scene background, for a small preview on its card.
    const shown = new Map(backgrounds.scenePlaces().map((p) => [p.locationId, p.url]))
    return { ...view, locations: view.locations.map((l) => ({ ...l, backgroundUrl: shown.get(l.id) ?? null })) }
  })
  handle(IPC.getRemovedMemory, () => images.withCharacterPortraits(memory.repo.removedMemory()))
  handle(IPC.removeMemory, (kind: MemoryKind, id: string) => memory.repo.removeRecord(kind, id))
  handle(IPC.restoreMemory, (kind: MemoryKind, id: string) => memory.repo.restoreRecord(kind, id))
  handle(IPC.removeMemories, (items: Array<{ kind: MemoryKind; id: string }>) => memory.repo.setRemovedMany(items, true))
  handle(IPC.restoreMemories, (items: Array<{ kind: MemoryKind; id: string }>) => memory.repo.setRemovedMany(items, false))
  handle(IPC.deleteMemoriesForever, (items: Array<{ kind: MemoryKind; id: string }>) => memory.repo.deleteForever(items))

  // World editor: memories you add and change yourself. Your edit is your approval.
  const editor = new WorldEditor(() => universes.requireOpenDatabase())
  handle(IPC.addMemory, (kind: MemoryKind, fields: MemoryFields) => editor.add(kind, fields))
  handle(IPC.editMemory, (kind: MemoryKind, id: string, fields: MemoryFields) => editor.edit(kind, id, fields))
  handle(IPC.getMemoryFields, (kind: MemoryKind, id: string) => editor.fields(kind, id))
  handle(IPC.getMemoryHistory, (kind: MemoryKind, id: string) => editor.historyOf(kind, id))

  // Timeline: events and world-state changes in story order. Reordering only moves an event.
  const timeline = new Timeline(() => universes.requireOpenDatabase())
  handle(IPC.getTimeline, () => timeline.build())
  handle(IPC.moveEvent, (id: string, direction: 'earlier' | 'later') => {
    if (direction !== 'earlier' && direction !== 'later') throw new Error('Unknown direction.')
    timeline.moveEvent(id, direction)
  })

  // Character spotlight: who has been away from the story too long, per chat.
  handle(IPC.getSpotlight, (conversationId: string) => chat.spotlightFor(conversationId))
  handle(IPC.setSpotlight, (conversationId: string, choices: SpotlightChoices) => {
    chat.spotlight.setChoices(conversationId, choices)
    return chat.spotlightFor(conversationId)
  })

  // Bonds (relationship tracker): how characters feel about you, per chat.
  handle(IPC.getChatBonds, (conversationId: string) =>
    chat.bonds.forChat(conversationId, repo.getConversation(conversationId).userName, (id) => images.characterPortraitUrl(id))
  )
  handle(IPC.adjustBond, (conversationId: string, characterId: string, adjustment: BondAdjustment) =>
    chat.bonds.adjust(conversationId, characterId, adjustment)
  )

  // Story checkpoints and routes: go back to a saved moment, chat AND world together.
  const notReplying = (conversationId: string) => {
    if (chat.isReplying(conversationId)) throw new Error('Wait for the reply to finish (or press Stop) first.')
  }
  const conversationOfCheckpoint = (id: string) => {
    const row = universes.requireOpenDatabase().prepare('SELECT conversation_id FROM checkpoints WHERE id = ?').get(id) as
      | { conversation_id: string }
      | undefined
    if (!row) throw new Error('That checkpoint no longer exists.')
    return row.conversation_id
  }
  const conversationOfRoute = (id: string) => {
    const row = universes.requireOpenDatabase().prepare('SELECT conversation_id FROM story_routes WHERE id = ?').get(id) as
      | { conversation_id: string }
      | undefined
    if (!row) throw new Error('That route no longer exists.')
    return row.conversation_id
  }
  handle(IPC.getCheckpoints, (conversationId: string, showHidden?: boolean) => checkpoints.forChat(conversationId, Boolean(showHidden)))
  handle(IPC.saveCheckpoint, (conversationId: string, label: string) => {
    notReplying(conversationId)
    return checkpoints.save(conversationId, String(label ?? ''))
  })
  handle(IPC.previewRewind, (checkpointId: string) => checkpoints.preview(checkpointId))
  handle(IPC.rewindToCheckpoint, (checkpointId: string) => {
    notReplying(conversationOfCheckpoint(checkpointId))
    return checkpoints.rewind(checkpointId)
  })
  handle(IPC.startRoute, (checkpointId: string, name: string) => {
    notReplying(conversationOfCheckpoint(checkpointId))
    return checkpoints.startRoute(checkpointId, String(name ?? ''))
  })
  handle(IPC.previewRouteSwitch, (routeId: string) => checkpoints.previewRoute(routeId))
  handle(IPC.switchRoute, (routeId: string) => {
    notReplying(conversationOfRoute(routeId))
    return checkpoints.switchRoute(routeId)
  })
  handle(IPC.renameRoute, (routeId: string, name: string) => checkpoints.renameRoute(routeId, String(name ?? '')))
  handle(IPC.setCheckpointHidden, (checkpointId: string, hidden: boolean) => checkpoints.setHidden(checkpointId, Boolean(hidden)))

  // Context rollover. It only ever adds "Story so far" summaries; messages are never changed.
  handle(IPC.contextStatus, (conversationId: string) => context.status(conversationId))
  handle(IPC.refreshContext, (conversationId: string) => context.rollover(conversationId, false))
  handle(IPC.cancelContextRefresh, (conversationId: string) => context.cancel(conversationId))
  handle(IPC.listContextSummaries, (conversationId: string) => context.versions(conversationId))
  handle(IPC.editContextSummary, (conversationId: string, summaryId: string, text: string) =>
    context.editSummary(conversationId, summaryId, text)
  )
}

/** Asks for picture files with the system's file picker, and reads them. Null if cancelled. */
async function pickPictureFiles(event: Electron.IpcMainInvokeEvent, title: string): Promise<ImageUpload[] | null> {
  const window = BrowserWindow.fromWebContents(event.sender)
  const options = {
    title,
    properties: ['openFile' as const, 'multiSelections' as const],
    filters: [{ name: 'Pictures (PNG, JPG, WebP, GIF)', extensions: IMAGE_EXTENSIONS }]
  }
  const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) return null
  if (picked.filePaths.length > IMAGE_BATCH_MAX) throw new Error(`Add at most ${IMAGE_BATCH_MAX} pictures at a time.`)
  const uploads: ImageUpload[] = []
  for (const path of picked.filePaths) {
    // Check the size before reading, so a huge file is never loaded into memory.
    if ((await stat(path)).size > IMAGE_MAX_BYTES)
      throw new Error(`"${basename(path)}" is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB. Try a smaller copy of the picture.`)
    uploads.push({ name: basename(path), data: await readFile(path) })
  }
  return uploads
}
