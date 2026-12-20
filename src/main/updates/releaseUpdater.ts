import type { UpdateCheckResult, UpdateEvent, UpdateStatus } from '@shared/types'

/*
 * Updates for the downloadable version (the installer from the GitHub Releases page).
 *
 * People who installed Worldkeeper from a release have no Git or Node.js, so this
 * updater doesn't build anything. It asks GitHub for the newest release, downloads
 * its installer and runs it:
 *
 *   1. Check for updates reads latest.yml from the newest release. That small file
 *      names the newest version and its installer, with a checksum.
 *   2. Update now downloads the installer. electron-updater compares it with the
 *      checksum, so a broken or swapped download is never run.
 *   3. The installer runs quietly over the installed app and reopens it.
 *
 * Your universes live in %APPDATA%\Worldkeeper, a different folder. The installer
 * doesn't touch it.
 *
 * The work itself is done by electron-updater (the standard updater for Electron
 * apps). It is passed in as `engine`, so tests can use a fake one.
 */

/** The parts of electron-updater's autoUpdater this file uses. */
export interface ReleaseEngine {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  checkForUpdates(): Promise<{ updateInfo: ReleaseInfo; isUpdateAvailable?: boolean } | null>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown
}

export interface ReleaseInfo {
  version: string
  releaseDate?: string
  releaseName?: string | null
  /** The release's description: text, HTML, or one note per version. */
  releaseNotes?: string | Array<{ version: string; note: string | null }> | null
}

export interface ReleaseUpdaterOptions {
  /** The version this copy is (package.json's version at build time). */
  version: string
  builtAt: string
  /** True for the installed app; false when running with npm run dev. */
  installed: boolean
  /** Loads electron-updater. Only called for the installed app. */
  engine: () => ReleaseEngine
  emit: (event: UpdateEvent) => void
}

export class ReleaseUpdater {
  private busy = false
  private cancelled = false
  private available: ReleaseInfo | null = null
  private loaded: ReleaseEngine | null = null
  private lastPercent = -1

  constructor(private readonly options: ReleaseUpdaterOptions) {}

  async load(): Promise<void> {
    // Nothing to read: releases need no settings.
  }

  status(): UpdateStatus {
    return {
      channel: 'release',
      version: this.options.version,
      builtCommit: '',
      builtModified: false,
      builtAt: this.options.builtAt,
      sourceFolder: '',
      installed: this.options.installed,
      busy: this.busy
    }
  }

  async setSourceFolder(): Promise<UpdateStatus> {
    throw new Error('The downloaded version updates from the Releases page, so it has no code folder.')
  }

  async check(): Promise<UpdateCheckResult> {
    if (this.busy) throw new Error('An update is already running.')
    if (!this.options.installed) throw new Error("You're running Worldkeeper with npm run dev, so there is no installed copy to update.")
    let result: Awaited<ReturnType<ReleaseEngine['checkForUpdates']>>
    try {
      result = await this.engine().checkForUpdates()
    } catch (error) {
      throw new Error(explainReleaseFailure((error as Error).message))
    }
    if (!result) throw new Error("Couldn't ask GitHub for the newest version. Try again in a minute.")
    const info = result.updateInfo
    const newer = result.isUpdateAvailable ?? isNewer(info.version, this.options.version)
    this.available = newer ? info : null
    return {
      upToDate: !newer,
      latestCommit: info.version,
      changes: newer ? releaseChanges(info) : [],
      unknownBase: false,
      modifiedBuild: false
    }
  }

  async update(): Promise<void> {
    if (this.busy) throw new Error('An update is already running.')
    const { emit } = this.options
    if (!this.available) {
      emit({ type: 'error', message: 'Press Check for updates first.' })
      return
    }
    this.busy = true
    this.cancelled = false
    this.lastPercent = -1
    try {
      emit({ type: 'step', step: 0 })
      emit({ type: 'log', line: `Downloading Worldkeeper ${this.available.version}…` })
      await this.engine().downloadUpdate()
      if (this.cancelled) throw new Error('cancelled')
      emit({ type: 'log', line: 'Downloaded, and the checksum matches.' })
      emit({ type: 'step', step: 1 })
      emit({ type: 'done', restarting: true, message: 'Installing the update. Worldkeeper will close and reopen by itself.' })
      // Quietly over the current copy, then open it again.
      setTimeout(() => this.engine().quitAndInstall(true, true), 1500)
    } catch (error) {
      const message = this.cancelled ? 'Update stopped. Nothing was installed.' : explainReleaseFailure((error as Error).message)
      emit({ type: 'error', message })
    } finally {
      this.busy = false
    }
  }

  /** The download can't be stopped halfway, but nothing is installed after Stop. */
  cancel(): void {
    if (this.busy) this.cancelled = true
  }

  private engine(): ReleaseEngine {
    if (this.loaded) return this.loaded
    const engine = this.options.engine()
    engine.autoDownload = false
    // Only install when you press Update now, never silently on quit.
    engine.autoInstallOnAppQuit = false
    engine.on('download-progress', ({ percent }) => {
      const step = Math.floor(percent / 10) * 10
      if (step === this.lastPercent) return
      this.lastPercent = step
      this.options.emit({ type: 'log', line: `Downloaded ${step}%` })
    })
    this.loaded = engine
    return engine
  }
}

/** True when version a (like "0.3.0") is newer than b. */
export function isNewer(a: string, b: string): boolean {
  const parts = (v: string) => v.replace(/^v/, '').split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return false
}

/** The release notes as a short list for the Updates panel. */
export function releaseChanges(info: ReleaseInfo): UpdateCheckResult['changes'] {
  const date = info.releaseDate ?? ''
  const notes = info.releaseNotes
  const text = Array.isArray(notes) ? notes.map((n) => n.note ?? '').join('\n') : (notes ?? '')
  const lines = text
    .replace(/<\/(p|li|h\d)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+\.)\s*/, '').replace(/^#+\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 15)
  const title = info.releaseName?.trim() || `Worldkeeper ${info.version}`
  if (!lines.length) return [{ hash: info.version, title, date }]
  return lines.map((line, i) => ({ hash: `${info.version}-${i}`, title: line, date }))
}

/** Turns electron-updater's error into a plain explanation. */
export function explainReleaseFailure(message: string): string {
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|net::ERR_|getaddrinfo|network/i.test(message))
    return `Couldn't reach GitHub. Check your internet connection and try again.\n\n${message}`
  if (/404|latest\.yml|Cannot find/i.test(message))
    return `GitHub has no downloadable release yet (or it is still being uploaded). Try again later.\n\n${message}`
  if (/sha512|checksum/i.test(message))
    return `The download was damaged (its checksum didn't match), so it wasn't installed. Try again.\n\n${message}`
  return `Updating failed.\n\n${message}`
}
