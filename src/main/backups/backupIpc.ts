import { BrowserWindow, dialog, shell } from 'electron'
import { IPC } from '@shared/ipc'
import type { BackupSettings } from '@shared/types'
import type { UniverseManager } from '../universes/universeManager'
import type { SettingsStore } from '../settings/settingsStore'
import type { BackupService } from './backupService'

type Handle = <A extends unknown[], T>(channel: string, fn: (...args: A) => Promise<T> | T) => void
type HandleWithEvent = <A extends unknown[], T>(
  channel: string,
  fn: (event: Electron.IpcMainInvokeEvent, ...args: A) => Promise<T> | T
) => void

/** Settings → Backups and the overview's "Back up now" (see backupService.ts). */
export function registerBackupIpc(
  handle: Handle,
  handleWithEvent: HandleWithEvent,
  backups: BackupService,
  universes: UniverseManager,
  settings: SettingsStore,
  stopAll: () => void
): void {
  handle(IPC.backupOverview, () => backups.overview())
  handle(IPC.saveBackupSettings, (update: Partial<BackupSettings>) => backups.saveSettings(update))
  handleWithEvent(IPC.pickBackupFolder, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Pick a folder for your backups',
      defaultPath: backups.folder,
      properties: ['openDirectory' as const, 'createDirectory' as const]
    }
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) return null
    return backups.saveSettings({ folder: picked.filePaths[0] })
  })
  handle(IPC.openBackupFolder, async () => {
    const error = await shell.openPath(await backups.openFolderPath())
    if (error) throw new Error(error)
  })
  // With a universe id: just that one. Without: every universe and your personas.
  handle(IPC.backupNow, (universeId?: string) => (universeId ? backups.backupNow(universeId) : backups.backupAll()))
  handle(IPC.restoreBackup, async (target: string, backupId: string) => {
    // Nothing may write to the universe while it is being replaced.
    if (universes.openUniverseId === target) stopAll()
    const result = await backups.restore(target, backupId)
    if (result.reopened && result.universeId === universes.openUniverseId) await settings.setLastUniverseId(result.universeId)
    return result
  })
  handle(IPC.restoreBackupAsCopy, (target: string, backupId: string) => backups.restoreAsCopy(target, backupId))
  handle(IPC.deleteBackup, (target: string, backupId: string) => backups.deleteBackup(target, backupId))
}
