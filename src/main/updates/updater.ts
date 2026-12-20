import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join, relative, resolve, isAbsolute } from 'node:path'
import type { UpdateChange, UpdateCheckResult, UpdateEvent, UpdateStatus } from '@shared/types'
import { readJson, writeFileAtomic } from '../fileUtils'
import type { CommandRunner } from './commandRunner'

/*
 * How the update button works (Settings → Updates):
 *
 *   1. git downloads the newest code from GitHub into the source folder
 *      (the folder you build Worldkeeper in). If files there were changed by hand, git first
 *      tucks those changes away in a "stash", so nothing is lost.
 *   2. npm install fetches the building blocks (libraries) the code needs.
 *   3. npm run package:win builds a new installer in a fresh folder,
 *      dist\update-<time>. A fresh folder each time, because Windows refuses to
 *      empty a folder while anything uses a file in it (an Explorer window, a
 *      virus scan, or Worldkeeper started from dist\win-unpacked). That gave
 *      "EBUSY: resource busy or locked" and stopped the update.
 *   4. The installer runs quietly over the installed app and reopens it.
 *
 * Your universes live in %APPDATA%\Worldkeeper, a different folder. No step
 * here reads or writes it, and the installer doesn't touch it either.
 */

export interface BuildInfo {
  commit: string
  /** The code had hand-made changes when it was built, so the commit doesn't tell the whole story. */
  modified?: boolean
  builtAt: string
  version: string
  /** The folder the app was built in, used as the source folder until you pick another. */
  sourceFolder: string
}

export interface UpdaterOptions {
  /** Where the chosen source folder is remembered (updater.json in the data folder). */
  configFile: string
  /** Worldkeeper's data folder: the source folder may never be inside it. */
  dataFolder: string
  build: BuildInfo
  installed: boolean
  runner: CommandRunner
  /** Starts the new installer and quits the app. Only called for the installed app. */
  launchInstaller: (installerPath: string) => void
  emit: (event: UpdateEvent) => void
}

const BRANCH = 'main'

export class Updater {
  private sourceFolder: string
  private busy = false
  private cancelled = false

  constructor(private readonly options: UpdaterOptions) {
    this.sourceFolder = options.build.sourceFolder
  }

  async load(): Promise<void> {
    if (!existsSync(this.options.configFile)) return
    try {
      const saved = await readJson<{ sourceFolder?: string }>(this.options.configFile)
      if (saved.sourceFolder) this.sourceFolder = saved.sourceFolder
    } catch (error) {
      console.warn('updater.json could not be read; using the build folder.', error)
    }
  }

  status(): UpdateStatus {
    return {
      channel: 'source',
      version: this.options.build.version,
      builtCommit: this.options.build.commit,
      builtModified: this.options.build.modified === true,
      builtAt: this.options.build.builtAt,
      sourceFolder: this.sourceFolder,
      installed: this.options.installed,
      busy: this.busy
    }
  }

  async setSourceFolder(folder: string): Promise<UpdateStatus> {
    await this.checkFolder(folder)
    this.sourceFolder = folder
    await writeFileAtomic(this.options.configFile, JSON.stringify({ sourceFolder: folder }, null, 2))
    return this.status()
  }

  /** Asks GitHub for the newest code and lists what changed since this copy was built. */
  async check(): Promise<UpdateCheckResult> {
    if (this.busy) throw new Error('An update is already running.')
    const folder = this.sourceFolder
    await this.checkFolder(folder)
    await this.requireGit(folder)
    await this.fetch(folder)
    const latest = (await this.git(folder, ['rev-parse', `origin/${BRANCH}`])).trim()
    const built = this.options.build.commit
    const modified = this.options.build.modified === true
    if (built && built === latest && !modified)
      return { upToDate: true, latestCommit: latest, changes: [], unknownBase: false, modifiedBuild: false }

    // No "^{commit}" here: on Windows commands run through cmd.exe, which eats the ^.
    const kind = built === '' ? null : await this.options.runner.run('git', ['cat-file', '-t', built], folder)
    const known = kind !== null && kind.code === 0 && kind.output.trim() === 'commit'
    const range = known ? [`${built}..origin/${BRANCH}`] : ['-n', '15', `origin/${BRANCH}`]
    const log = await this.git(folder, ['log', '--no-merges', '--format=%h%x09%cI%x09%s', ...range])
    const changes: UpdateChange[] = log
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => {
        const [hash, date, ...title] = line.split('\t')
        return { hash, date, title: title.join('\t') }
      })
    // Built from a commit that is already part of the newest code, with nothing new: up to date.
    // A build with hand-made changes is never called up to date: rebuilding from GitHub's code is the safe choice.
    const upToDate = !modified && known && changes.length === 0 && (await this.isAncestor(folder, latest, built))
    return { upToDate, latestCommit: latest, changes, unknownBase: !known, modifiedBuild: modified }
  }

  /** Runs the whole update. Progress arrives through emit(); the promise ends when it finishes or fails. */
  async update(): Promise<void> {
    if (this.busy) throw new Error('An update is already running.')
    this.busy = true
    this.cancelled = false
    const folder = this.sourceFolder
    const { emit } = this.options
    const log = (line: string) => emit({ type: 'log', line })
    try {
      await this.checkFolder(folder)
      await this.requireGit(folder)

      emit({ type: 'step', step: 0 })
      await this.fetch(folder, log)
      const changed = (await this.git(folder, ['status', '--porcelain'])).trim()
      if (changed) {
        log('Some files in the source folder were changed by hand. Saving them in a git stash first…')
        const label = `Worldkeeper update backup ${new Date().toISOString()}`
        await this.git(folder, ['-c', 'user.name=Worldkeeper', '-c', 'user.email=worldkeeper@localhost', 'stash', 'push', '--include-untracked', '-m', label], log)
        log(`Saved. You can get them back with: git stash list`)
      }
      await this.git(folder, ['checkout', '-B', BRANCH, `origin/${BRANCH}`], log)
      await this.git(folder, ['reset', '--hard', `origin/${BRANCH}`], log)
      this.throwIfCancelled()

      emit({ type: 'step', step: 1 })
      await this.npm(folder, ['install', '--no-audit', '--no-fund'], log, 'npm install')
      this.throwIfCancelled()

      emit({ type: 'step', step: 2 })
      const output = `update-${Date.now()}`
      await this.cleanOldBuilds(folder, log)
      // "npm run x -- args" hands args to the script's last program, electron-builder.
      await this.npm(folder, ['run', 'package:win', '--', `--config.directories.output=dist/${output}`], log, 'Building the installer')
      this.throwIfCancelled()

      const installer = await this.findInstaller(join(folder, 'dist', output), folder)
      if (!this.options.installed) {
        emit({
          type: 'done',
          restarting: false,
          message: `The new code is downloaded and the installer is built (${installer}). You're running with npm run dev, so restart it to see the changes.`
        })
        return
      }
      emit({ type: 'step', step: 3 })
      log(`Starting ${installer}`)
      emit({ type: 'done', restarting: true, message: 'Installing the update. Worldkeeper will close and reopen by itself.' })
      this.options.launchInstaller(installer)
    } catch (error) {
      const message = this.cancelled ? 'Update stopped. Nothing was installed.' : (error as Error).message
      emit({ type: 'error', message })
    } finally {
      this.busy = false
    }
  }

  cancel(): void {
    if (!this.busy) return
    this.cancelled = true
    this.options.runner.cancel()
  }

  // ---------------------------------------------------------------------------

  /** The source folder must be Worldkeeper's code (a git folder with its package.json), never the data folder. */
  private async checkFolder(folder: string): Promise<void> {
    if (!folder) throw new Error('Pick the folder that holds Worldkeeper\'s code first (Change folder).')
    if (!existsSync(folder)) throw new Error(`The folder ${folder} doesn't exist. Pick the folder that holds Worldkeeper's code.`)
    const inside = relative(resolve(this.options.dataFolder), resolve(folder))
    if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside)))
      throw new Error('That is Worldkeeper\'s data folder, where your universes live. Pick the code folder instead.')
    const pkgPath = join(folder, 'package.json')
    let name = ''
    try {
      name = (JSON.parse(await readFile(pkgPath, 'utf8')) as { name?: string }).name ?? ''
    } catch {
      /* handled below */
    }
    if (name !== 'worldkeeper') throw new Error(`${folder} doesn't look like Worldkeeper's code (no Worldkeeper package.json there).`)
    if (!existsSync(join(folder, '.git')))
      throw new Error(`${folder} isn't connected to GitHub (it has no .git folder), so it can't download updates.`)
  }

  private async requireGit(folder: string): Promise<void> {
    const result = await this.options.runner.run('git', ['--version'], folder)
    if (result.code !== 0)
      throw new Error('Git isn\'t installed, or Windows can\'t find it. Install it from git-scm.com (the default options are fine), then try again.')
  }

  /**
   * Downloads the newest main from GitHub into origin/main.
   *
   * The refspec ("+refs/heads/main:refs/remotes/origin/main") is spelled out on purpose.
   * A plain "git fetch origin main" only moves origin/main when the folder's git
   * settings say so (remote.origin.fetch). A copy can be set up without that line, so
   * every fetch downloaded the code but left origin/main where it was, and the app kept
   * saying "You have the newest version". With the refspec, origin/main always moves.
   */
  private async fetch(folder: string, onLine?: (line: string) => void): Promise<void> {
    const result = await this.options.runner.run(
      'git',
      ['fetch', '--no-tags', 'origin', `+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`],
      folder,
      onLine
    )
    if (result.code !== 0) throw new Error(explainFetchFailure(result.output))
    // Make sure origin/main really is what GitHub just sent (FETCH_HEAD), so a stale copy can never pass as new.
    const fetched = await this.options.runner.run('git', ['rev-parse', 'FETCH_HEAD'], folder)
    const tracked = await this.options.runner.run('git', ['rev-parse', `origin/${BRANCH}`], folder)
    if (fetched.code === 0 && tracked.code === 0 && fetched.output.trim() !== tracked.output.trim())
      throw new Error(
        `GitHub sent the newest code (${fetched.output.trim().slice(0, 7)}), but git didn't store it as origin/${BRANCH}. ` +
          'Nothing was changed. Please tell Claude about this message.'
      )
  }

  private async git(folder: string, args: string[], onLine?: (line: string) => void): Promise<string> {
    const result = await this.options.runner.run('git', args, folder, onLine)
    if (result.code !== 0) throw new Error(`git ${args.filter((a) => !a.startsWith('user.')).join(' ')} failed:\n${lastLines(result.output)}`)
    return result.output
  }

  private async npm(folder: string, args: string[], onLine: (line: string) => void, label: string): Promise<void> {
    const result = await this.options.runner.run('npm', args, folder, onLine)
    if (result.code === 0) return
    if (/not recognized|command not found|ENOENT/i.test(result.output))
      throw new Error('Node.js (npm) isn\'t installed, or Windows can\'t find it. Install it from nodejs.org, then try again.')
    const busy = /EBUSY|resource busy or locked|EPERM/i.test(result.output)
      ? '\n\nA file in the build folder is in use. Close any Explorer window showing the dist folder and any Worldkeeper started from dist\\win-unpacked, then try again. Restarting the PC also frees it.'
      : ''
    throw new Error(`${label} failed:\n${lastLines(result.output)}${busy}`)
  }

  private async isAncestor(folder: string, ancestor: string, of: string): Promise<boolean> {
    return (await this.options.runner.run('git', ['merge-base', '--is-ancestor', ancestor, of], folder)).code === 0
  }

  private async findInstaller(outputFolder: string, folder: string): Promise<string> {
    const pkg = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8')) as { version: string }
    const installer = join(outputFolder, `Worldkeeper Setup ${pkg.version}.exe`)
    if (!existsSync(installer)) throw new Error(`The build finished, but the installer wasn't found at ${installer}.`)
    return installer
  }

  /** Removes earlier update builds (each is about 400 MB). A folder that is still in use is simply left for next time. */
  private async cleanOldBuilds(folder: string, log: (line: string) => void): Promise<void> {
    const dist = join(folder, 'dist')
    if (!existsSync(dist)) return
    for (const name of await readdir(dist)) {
      if (!name.startsWith('update-')) continue
      try {
        await rm(join(dist, name), { recursive: true, force: true })
      } catch {
        log(`Couldn't remove the old build ${name} (something is using it). It will be tried again next time.`)
      }
    }
  }

  private throwIfCancelled(): void {
    if (this.cancelled) throw new Error('cancelled')
  }
}

/** Turns git's error output into a plain explanation, with git's own last lines underneath. */
export function explainFetchFailure(output: string): string {
  const details = `\n\nWhat git said:\n${lastLines(output, 6)}`
  if (/from proxy|proxy/i.test(output) && /403|407|CONNECT/i.test(output))
    return `A proxy (a middleman for internet traffic) blocked the connection to GitHub. If you don't use a proxy on purpose, check git's proxy setting with "git config --global --get http.proxy".${details}`
  if (/could not resolve host|unable to access|timed out|failed to connect|connection (was )?reset|network is unreachable/i.test(output))
    return `Couldn't reach GitHub. Check your internet connection and try again.${details}`
  if (/repository not found/i.test(output))
    return `GitHub says it can't find the repository. If it is private, git must be signed in to a GitHub account that can see it. Open a terminal in the code folder, run "git fetch", sign in when asked, then try again.${details}`
  if (/authentication|could not read username|terminal prompts disabled|403|401|logon failed|credential/i.test(output))
    return `GitHub said no: git needs to sign in to your GitHub account. Open a terminal in the code folder, run "git fetch", sign in when asked, then try again.${details}`
  return `Downloading from GitHub failed.${details}`
}

function lastLines(text: string, count = 12): string {
  return text.trim().split('\n').slice(-count).join('\n')
}
