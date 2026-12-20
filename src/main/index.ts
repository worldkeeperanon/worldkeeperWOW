import { app, BrowserWindow, net, safeStorage, shell } from 'electron'
import { outfitPromptList } from '@shared/outfits'
import { join } from 'node:path'
import {
  backupsConfigFile,
  defaultBackupsFolder,
  configureDataFolder,
  dataFolder,
  libraryImagesFolder,
  modelsFolder,
  personasFile,
  settingsFile,
  universesFolder,
  updaterFile,
  windowStateFile
} from './paths'
import { LocalModelManager } from './search/localModel'
import { MemorySearch } from './search/memorySearch'
import { LOCAL_MODEL } from './search/embedders'
import { LibraryImageStore } from './images/libraryImages'
import { WorldImageRepository } from './images/worldImages'
import { BackgroundRepository } from './images/backgrounds'
import { CgRepository } from './images/cgs'
import { MapRepository } from './world/mapRepository'
import { registerWorldIpc } from './world/worldIpc'
import { sceneFromChat, type CgSceneCharacter } from './novelai/cgPrompt'
import { ImageService } from './images/imageService'
import { handleImageProtocol, registerImageScheme } from './images/imageProtocol'
import { PersonaStore } from './personas/personaStore'
import { UniverseManager } from './universes/universeManager'
import { SettingsStore } from './settings/settingsStore'
import { handle, registerIpc } from './ipc'
import { NovelAiService } from './novelai/novelaiService'
import { streamChatCompletion } from './ai/chatCompletion'
import { ImportService } from './import/importService'
import { ChatService } from './chat/chatService'
import { MemoryService } from './memory/memoryService'
import { ContextService } from './context/contextService'
import { IPC_EVENTS } from '@shared/ipc'
import type { UpdateEvent } from '@shared/types'
import { spawn } from 'node:child_process'
import { Updater } from './updates/updater'
import { ReleaseUpdater } from './updates/releaseUpdater'
import type { UpdaterLike } from './updates/updaterLike'
import { ShellCommandRunner } from './updates/commandRunner'
import { BackupService } from './backups/backupService'
import { loadWindowState, WindowStateKeeper } from './comfort/windowState'
import { attachWindowComforts, registerComfortIpc, windowPlacement } from './comfort/comfort'
import { attachContextMenu } from './comfort/contextMenu'

configureDataFolder()
// The wk-image:// address scheme for pictures has to be announced before the app is ready.
registerImageScheme()

// Only one copy of Worldkeeper may run at once: two copies writing to the same
// universe database at the same time could corrupt it.
if (!app.requestSingleInstanceLock()) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
// Where the window was and how far it was zoomed, read when the app is ready.
let windowState: WindowStateKeeper | null = null

const universes = new UniverseManager(universesFolder(), async (folder) => {
  // Deleted universes go to the Windows Recycle Bin, so a mistake can be undone.
  await shell.trashItem(folder)
})

const settings = new SettingsStore(settingsFile(), {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
  decrypt: (encoded) => safeStorage.decryptString(Buffer.from(encoded, 'base64'))
})

// Your personas (shared by every universe). Each universe gets its own copy when one is played there.
const personas = new PersonaStore(personasFile())

// Pictures: library personas' pictures in Images\, each universe's own in its folder.
const libraryImages = new LibraryImageStore(libraryImagesFolder())
const worldImages = new WorldImageRepository({
  getDb: () => universes.requireOpenDatabase(),
  getUniverseId: () => universes.openUniverseId ?? '',
  getFolder: () => universes.requireOpenFolder()
})
const images = new ImageService(personas, libraryImages, worldImages, () => universes.openUniverseId !== null)
// Scene backgrounds for places, in the same universe folder.
const backgrounds = new BackgroundRepository({
  getDb: () => universes.requireOpenDatabase(),
  getUniverseId: () => universes.openUniverseId ?? '',
  getFolder: () => universes.requireOpenFolder()
})

// CGs (big story pictures in visual novel mode) and the CG gallery, in the same universe folder.
const cgs = new CgRepository({
  getDb: () => universes.requireOpenDatabase(),
  getUniverseId: () => universes.openUniverseId ?? '',
  getFolder: () => universes.requireOpenFolder()
})

// World maps (pictures with places pinned on them), in the same universe folder.
const maps = new MapRepository({
  getDb: () => universes.requireOpenDatabase(),
  getUniverseId: () => universes.openUniverseId ?? '',
  getFolder: () => universes.requireOpenFolder()
})

// NovelAI pictures, made with your own NovelAI account.
const novelai = new NovelAiService({
  settings,
  images,
  backgrounds,
  personas,
  worldCharacter: (id) =>
    (universes
      .requireOpenDatabase()
      .prepare('SELECT name, summary FROM characters WHERE id = ? AND archived_at IS NULL')
      .get(id) as { name: string; summary: string } | undefined) ?? null,
  stream: streamChatCompletion,
  cgScene: (conversationId) => {
    const characters = (
      universes
        .requireOpenDatabase()
        .prepare('SELECT name, aliases, summary FROM characters WHERE archived_at IS NULL AND is_persona = 0')
        .all() as Array<{ name: string; aliases: string; summary: string }>
    ).map((r): CgSceneCharacter => ({ name: r.name, aliases: parseAliases(r.aliases), summary: r.summary }))
    return sceneFromChat(chat.repo.getConversation(conversationId), characters)
  },
  // Lets a development copy talk to a pretend NovelAI server. The installed app always uses NovelAI.
  host: !app.isPackaged ? process.env.WORLDKEEPER_NOVELAI_HOST || undefined : undefined
})

const chat = new ChatService(universes, settings)
chat.repo.findLibraryPersona = (id) => personas.get(id)
chat.repo.portraitFor = (characterId) => worldImages.portraitUrl(characterId)
// Who has expression pictures, so the narrator can tag their expressions (see shared/expressions.ts).
chat.expressionCast = () =>
  worldImages.portraits().map((c) => ({ name: c.name, labels: [...new Set(c.expressions.map((e) => e.label))] }))
// Who has outfit sets, so the narrator can tag a change of clothes (see shared/outfits.ts).
chat.outfitCast = () => outfitPromptList(worldImages.portraits())
chat.repo.onPersonaCopied = (characterId, libraryId) => {
  // Missing pictures must never stop a story from starting.
  try {
    images.copyLibraryToWorld(characterId, libraryId)
  } catch (error) {
    console.warn('Could not copy persona pictures into the universe:', error)
  }
}
const imports = new ImportService(universes)
// Scan progress goes to every open window (there is only one, but this stays correct).
const memory = new MemoryService(universes, settings, (event) => {
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(IPC_EVENTS.memoryScan, event)
})
// Context rollover ("Refresh context"): summaries of older messages, see context/contextService.ts.
const context = new ContextService(universes, settings, chat, memory, (event) => {
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(IPC_EVENTS.contextEvent, event)
})

// Smarter memory search: finds memories by meaning, with the small built-in model
// (downloaded once into Models\) or the AI server's embeddings. See search/.
// net.fetch downloads through Chromium, so it respects Windows' proxy settings.
const search = new MemorySearch(
  universes,
  settings,
  new LocalModelManager(join(modelsFolder(), LOCAL_MODEL.id), (input, init) => net.fetch(input as string, init)),
  () => memory.repo.worldMemory()
)
search.onChange = (status) => {
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(IPC_EVENTS.searchStatus, status)
}
chat.search = search
// The update button (Settings → Updates). The build facts come from electron.vite.config.mts.
// The downloadable version updates from GitHub Releases; a copy built on your own PC
// updates by building the newest code from its code folder.
const emitUpdate = (event: UpdateEvent) => {
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(IPC_EVENTS.updateEvent, event)
}
const updater: UpdaterLike = __BUILD_CHANNEL__ === 'release'
  ? new ReleaseUpdater({
      version: __BUILD_VERSION__,
      builtAt: __BUILD_TIME__,
      installed: app.isPackaged,
      // Loaded only here: electron-updater sets itself up the moment it is first used.
      engine: () => (require('electron-updater') as typeof import('electron-updater')).autoUpdater,
      emit: emitUpdate
    })
  : new Updater({
  configFile: updaterFile(),
  dataFolder: dataFolder(),
  build: { commit: __BUILD_COMMIT__, modified: __BUILD_MODIFIED__, builtAt: __BUILD_TIME__, version: __BUILD_VERSION__, sourceFolder: __BUILD_SOURCE__ },
  installed: app.isPackaged,
  runner: new ShellCommandRunner(),
  launchInstaller: (installer) => {
    // /S = install quietly over the current copy, --force-run = reopen Worldkeeper afterwards.
    // The installer waits for this app to close, so it starts on its own and we quit.
    spawn(installer, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    setTimeout(() => app.quit(), 1500)
  },
  emit: emitUpdate
})

// Backups of every universe and your personas (Settings → Backups), see backups/backupService.ts.
const backups = new BackupService({
  universes,
  configFile: backupsConfigFile(),
  defaultFolder: defaultBackupsFolder(),
  universesFolder: universesFolder(),
  library: {
    personasFile: personasFile(),
    imagesFolder: libraryImagesFolder(),
    reload: async () => {
      await personas.load()
      await libraryImages.load()
    }
  },
  // Deleting a backup by hand sends it to the Recycle Bin, like deleting a universe.
  removeFolder: async (folder) => {
    await shell.trashItem(folder)
  },
  emit: (event) => {
    for (const win of BrowserWindow.getAllWindows())
      if (!win.isDestroyed()) win.webContents.send(IPC_EVENTS.backupEvent, event)
  }
})

function createWindow(): void {
  windowState ??= new WindowStateKeeper(windowStateFile(), loadWindowState(windowStateFile()))
  mainWindow = new BrowserWindow({
    ...windowPlacement(windowState),
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#0e1014',
    title: 'Worldkeeper',
    // A dark custom title bar; Windows still draws the minimise/maximise/close buttons.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0e1014', symbolColor: '#a3a9b5', height: 36 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Security: the UI cannot use Node.js directly. It only gets the small API
      // the preload script exposes.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Windows' own spellchecker; suggestions come up on right-click (comfort/contextMenu.ts).
      spellcheck: true
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  attachWindowComforts(mainWindow, windowState)
  attachContextMenu(mainWindow)
  mainWindow.webContents.session.setSpellCheckerEnabled(settings.get().interface.spellcheck)

  // Open web links in the normal browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.whenReady().then(async () => {
  app.setAppUserModelId('com.worldkeeper.app')
  await settings.load()
  await personas.load()
  await libraryImages.load()
  await updater.load()
  await backups.load()
  handleImageProtocol({
    library: (id) => libraryImages.filePath(id),
    // Only pictures of the universe that is open right now.
    world: (universeId, id) =>
      universes.openUniverseId === universeId ? (worldImages.filePath(id) ?? backgrounds.filePath(id) ?? cgs.filePath(id) ?? maps.filePath(id)) : null
  })
  registerIpc(universes, settings, chat, memory, context, imports, personas, images, updater, search, novelai, backgrounds, cgs, backups)
  registerComfortIpc(handle, () => settings.get().interface.replyAlert)
  registerWorldIpc(handle, universes, maps, memory)

  if (settings.get().interface.reopenLastUniverse) {
    const lastId = settings.getLastUniverseId()
    if (lastId)
      await universes
        .open(lastId)
        .then(() => void backups.onOpened(lastId))
        .catch((e) => console.warn('Could not reopen universe:', e))
  }
  backups.start()

  createWindow()

  // The built-in model is fetched once, quietly in the background. Until it is
  // there (or if there is no internet), keyword search is used instead.
  if (settings.get().memory.search === 'local')
    search.models.download().catch((e) => console.warn('Could not download the meaning-search model:', e))
  search.indexInBackground()
})

// Before quitting, the open universe gets a last automatic backup (if it changed).
// Quitting waits for it, but never more than 20 seconds. Then the database is closed cleanly.
let quitBackupDone = false
app.on('before-quit', (event) => {
  chat.stopAll()
  memory.cancelAll()
  if (!quitBackupDone && universes.openUniverseId && backups.getSettings().automatic) {
    event.preventDefault()
    quitBackupDone = true
    const timeout = new Promise((resolve) => setTimeout(resolve, 20_000))
    void Promise.race([backups.beforeClose(universes.openUniverseId), timeout]).finally(() => app.quit())
    return
  }
  backups.stop()
  updater.cancel()
  universes.close()
})

app.on('window-all-closed', () => app.quit())

/** A character's other names, saved as a JSON list. */
function parseAliases(json: string): string[] {
  try {
    const list = JSON.parse(json)
    return Array.isArray(list) ? list.filter((a): a is string => typeof a === 'string') : []
  } catch {
    return []
  }
}
