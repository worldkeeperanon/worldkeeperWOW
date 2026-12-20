import { app } from 'electron'
import { join } from 'node:path'

// All of Worldkeeper's data lives under one folder:
//   %APPDATA%\Worldkeeper\
//     settings.json          app-wide settings (no world data)
//     personas.json          your personas, shared by every universe
//     Images\                your personas' pictures (images.json + one file per picture)
//     Universes\<id>\        one folder per universe
//     Models\                the meaning-search model (no world data)
//     Backups\               automatic backups (the folder can be changed in Settings → Backups)
export function configureDataFolder(): void {
  app.setPath('userData', join(app.getPath('appData'), 'Worldkeeper'))
}

export const dataFolder = (): string => app.getPath('userData')
export const universesFolder = (): string => join(dataFolder(), 'Universes')
export const settingsFile = (): string => join(dataFolder(), 'settings.json')
export const personasFile = (): string => join(dataFolder(), 'personas.json')
export const updaterFile = (): string => join(dataFolder(), 'updater.json')
export const libraryImagesFolder = (): string => join(dataFolder(), 'Images')
export const modelsFolder = (): string => join(dataFolder(), 'Models')
export const windowStateFile = (): string => join(dataFolder(), 'windowState.json')
export const backupsConfigFile = (): string => join(dataFolder(), 'backups.json')
export const defaultBackupsFolder = (): string => join(dataFolder(), 'Backups')
