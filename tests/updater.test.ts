import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { UpdateEvent } from '../src/shared/types'
import { ShellCommandRunner, type CommandRunner } from '../src/main/updates/commandRunner'
import { Updater, explainFetchFailure } from '../src/main/updates/updater'

// A real git "GitHub" (a bare repo) and a real clone as the code folder. npm is faked.
let root: string
let origin: string
let source: string
let dataFolder: string

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd }).toString().trim()

function commit(dir: string, file: string, text: string, message: string): string {
  writeFileSync(join(dir, file), text)
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}

/** Real git, pretend npm: "npm run package:win" writes the installer file. */
class FakeNpmRunner implements CommandRunner {
  real = new ShellCommandRunner()
  npmCalls: string[][] = []
  failBuild = false
  run(command: string, args: string[], cwd: string, onLine?: (line: string) => void) {
    if (command !== 'npm') return this.real.run(command, args, cwd, onLine)
    this.npmCalls.push(args)
    if (args[1] === 'package:win') {
      if (this.failBuild) return Promise.resolve({ code: 1, output: 'error TS2304: oops\n' })
      const out = args.find((a) => a.startsWith('--config.directories.output='))?.split('=')[1] ?? 'dist'
      mkdirSync(join(cwd, out), { recursive: true })
      writeFileSync(join(cwd, out, 'Worldkeeper Setup 0.1.0.exe'), 'installer')
    }
    onLine?.(`npm ${args.join(' ')} ok`)
    return Promise.resolve({ code: 0, output: 'ok\n' })
  }
  cancel() {}
}

let firstCommit: string
let runner: FakeNpmRunner
let events: UpdateEvent[]
let launched: string[]

function makeUpdater(commit: string, installed = true, modified = false) {
  return new Updater({
    configFile: join(dataFolder, 'updater.json'),
    dataFolder,
    build: { commit, modified, builtAt: '2026-12-05T10:00:00Z', version: '0.1.0', sourceFolder: source },
    installed,
    runner,
    launchInstaller: (path) => launched.push(path),
    emit: (e) => events.push(e)
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wk-update-'))
  origin = join(root, 'origin.git')
  source = join(root, 'code')
  dataFolder = join(root, 'data')
  mkdirSync(dataFolder)
  const seed = join(root, 'seed')
  mkdirSync(seed)
  git(seed, 'init', '-q', '-b', 'main')
  writeFileSync(join(seed, '.gitignore'), 'node_modules\ndist\n')
  firstCommit = commit(seed, 'package.json', JSON.stringify({ name: 'worldkeeper', version: '0.1.0' }), 'Milestone 1')
  git(root, 'clone', '-q', '--bare', seed, origin)
  git(root, 'clone', '-q', origin, source)
  // More work lands on "GitHub" after the code folder was set up.
  git(seed, 'remote', 'add', 'origin', origin)
  commit(seed, 'a.txt', 'a', 'Add visual novel mode')
  commit(seed, 'b.txt', 'b', 'Add the update button')
  git(seed, 'push', '-q', 'origin', 'main')
  runner = new FakeNpmRunner()
  events = []
  launched = []
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('update button', () => {
  it('lists what changed since this copy was built', async () => {
    const result = await makeUpdater(firstCommit).check()
    expect(result.upToDate).toBe(false)
    expect(result.unknownBase).toBe(false)
    expect(result.changes.map((c) => c.title)).toEqual(['Add the update button', 'Add visual novel mode'])
  })

  it('says up to date when built from the newest code', async () => {
    const latest = git(origin, 'rev-parse', 'main')
    const result = await makeUpdater(latest).check()
    expect(result).toMatchObject({ upToDate: true, changes: [] })
  })

  it('still offers an update when the build commit is unknown', async () => {
    const result = await makeUpdater('').check()
    expect(result.upToDate).toBe(false)
    expect(result.unknownBase).toBe(true)
    expect(result.changes).toHaveLength(3)
  })

  it('downloads, builds and starts the installer, keeping hand-made changes in a stash', async () => {
    writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'worldkeeper', version: '0.1.0', edited: true }))
    writeFileSync(join(source, 'notes.txt'), 'my notes')
    await makeUpdater(firstCommit).update()

    expect(events.filter((e) => e.type === 'step').map((e) => (e as { step: number }).step)).toEqual([0, 1, 2, 3])
    expect(events.at(-1)).toMatchObject({ type: 'done', restarting: true })
    expect(git(source, 'rev-parse', 'HEAD')).toBe(git(origin, 'rev-parse', 'main'))
    expect(existsSync(join(source, 'b.txt'))).toBe(true)
    expect(runner.npmCalls[0].join(' ')).toBe('install --no-audit --no-fund')
    // Built into a fresh dist/update-<time> folder, so a locked dist\\win-unpacked can't stop it (EBUSY).
    const output = runner.npmCalls[1].at(-1)!.split('=')[1]
    expect(runner.npmCalls[1].slice(0, 3)).toEqual(['run', 'package:win', '--'])
    expect(output).toMatch(/^dist\/update-\d+$/)
    expect(launched).toEqual([join(source, output, 'Worldkeeper Setup 0.1.0.exe')])
    // The hand-made changes are kept, not thrown away.
    expect(git(source, 'stash', 'list')).toContain('Worldkeeper update backup')
    git(source, 'stash', 'pop')
    expect(readFileSync(join(source, 'notes.txt'), 'utf8')).toBe('my notes')
  })

  it('clears earlier update builds before building, and leaves dist\\win-unpacked alone', async () => {
    mkdirSync(join(source, 'dist', 'update-1', 'win-unpacked'), { recursive: true })
    mkdirSync(join(source, 'dist', 'win-unpacked'), { recursive: true })
    await makeUpdater(firstCommit).update()
    expect(existsSync(join(source, 'dist', 'update-1'))).toBe(false)
    expect(existsSync(join(source, 'dist', 'win-unpacked'))).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'done' })
  })

  it('reports a failed build and installs nothing', async () => {
    runner.failBuild = true
    const updater = makeUpdater(firstCommit)
    await updater.update()
    const last = events.at(-1)
    expect(last?.type).toBe('error')
    expect((last as { message: string }).message).toContain('Building the installer failed')
    expect(launched).toEqual([])
    expect(updater.status().busy).toBe(false)
  })

  it('does not install when running with npm run dev', async () => {
    await makeUpdater(firstCommit, false).update()
    expect(events.at(-1)).toMatchObject({ type: 'done', restarting: false })
    expect(events.some((e) => e.type === 'step' && e.step === 3)).toBe(false)
    expect(launched).toEqual([])
  })

  it('refuses folders that are not Worldkeeper code, and the data folder', async () => {
    const updater = makeUpdater(firstCommit)
    await expect(updater.setSourceFolder(dataFolder)).rejects.toThrow(/data folder/)
    const other = join(root, 'other')
    mkdirSync(other)
    await expect(updater.setSourceFolder(other)).rejects.toThrow(/doesn't look like Worldkeeper/)
    await expect(updater.setSourceFolder(join(root, 'missing'))).rejects.toThrow(/doesn't exist/)
    const status = await updater.setSourceFolder(source)
    expect(status.sourceFolder).toBe(source)
    // Remembered for next time.
    const again = makeUpdater(firstCommit)
    await again.load()
    expect(again.status().sourceFolder).toBe(source)
  })
  it('sees new code even when the folder has no fetch line in its git settings (Sage\'s PC)', async () => {
    // Her copy's .git/config had [remote "origin"] with only a url, so a plain fetch never moved origin/main.
    git(source, 'config', '--unset-all', 'remote.origin.fetch')
    const latest = git(origin, 'rev-parse', 'main')
    expect(git(source, 'rev-parse', 'origin/main')).toBe(firstCommit)
    const result = await makeUpdater(firstCommit).check()
    expect(result.upToDate).toBe(false)
    expect(result.latestCommit).toBe(latest)
    expect(result.changes).toHaveLength(2)
  })

  it('offers an update when this copy was built from hand-changed code, even with nothing new', async () => {
    const latest = git(origin, 'rev-parse', 'main')
    const result = await makeUpdater(latest, true, true).check()
    expect(result).toMatchObject({ upToDate: false, modifiedBuild: true, changes: [] })
  })

  it('reports a failed download instead of saying up to date', async () => {
    git(source, 'remote', 'set-url', 'origin', join(root, 'nowhere.git'))
    await expect(makeUpdater(firstCommit).check()).rejects.toThrow(/Downloading from GitHub failed|GitHub/)
  })

  it('explains common git errors in plain words', () => {
    expect(explainFetchFailure("fatal: unable to access 'https://github.com/x/': Received HTTP code 403 from proxy after CONNECT")).toMatch(/proxy/)
    expect(explainFetchFailure('remote: Repository not found.\nfatal: repository not found')).toMatch(/signed in/)
    expect(explainFetchFailure("fatal: could not read Username for 'https://github.com': terminal prompts disabled")).toMatch(/sign in/)
    expect(explainFetchFailure('fatal: unable to access: Could not resolve host: github.com')).toMatch(/internet/)
    expect(explainFetchFailure('weird')).toMatch(/What git said:\nweird/)
  })
})
