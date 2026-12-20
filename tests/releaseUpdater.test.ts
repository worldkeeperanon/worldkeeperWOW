import { describe, expect, it, vi } from 'vitest'
import { explainReleaseFailure, isNewer, releaseChanges, ReleaseUpdater, type ReleaseEngine, type ReleaseInfo } from '../src/main/updates/releaseUpdater'
import type { UpdateEvent } from '../src/shared/types'

function fakeEngine(info: ReleaseInfo, opts: { fail?: string } = {}) {
  const listeners: Array<(p: { percent: number }) => void> = []
  const engine: ReleaseEngine & { installs: Array<[boolean?, boolean?]> } = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    installs: [],
    checkForUpdates: async () => {
      if (opts.fail) throw new Error(opts.fail)
      return { updateInfo: info }
    },
    downloadUpdate: async () => {
      for (const p of [5, 12, 50, 99, 100]) listeners.forEach((l) => l({ percent: p }))
      return []
    },
    quitAndInstall: (silent, forceRun) => void engine.installs.push([silent, forceRun]),
    on: (_event, listener) => listeners.push(listener)
  }
  return engine
}

function make(engine: ReleaseEngine, installed = true) {
  const events: UpdateEvent[] = []
  const updater = new ReleaseUpdater({ version: '0.2.0', builtAt: '2026-12-20T00:00:00Z', installed, engine: () => engine, emit: (e) => events.push(e) })
  return { updater, events }
}

describe('release updater', () => {
  it('compares versions', () => {
    expect(isNewer('0.3.0', '0.2.0')).toBe(true)
    expect(isNewer('v0.10.0', '0.9.9')).toBe(true)
    expect(isNewer('0.2.0', '0.2.0')).toBe(false)
    expect(isNewer('0.1.9', '0.2.0')).toBe(false)
  })

  it('says up to date when the newest release is this version', async () => {
    const engine = fakeEngine({ version: '0.2.0' })
    const { updater } = make(engine)
    const result = await updater.check()
    expect(result).toMatchObject({ upToDate: true, latestCommit: '0.2.0', changes: [] })
    // Never downloads or installs on its own.
    expect(engine.autoDownload).toBe(false)
    expect(engine.autoInstallOnAppQuit).toBe(false)
    expect(updater.status()).toMatchObject({ channel: 'release', version: '0.2.0', sourceFolder: '' })
  })

  it('lists the release notes, downloads, then installs quietly and reopens', async () => {
    vi.useFakeTimers()
    const engine = fakeEngine({ version: '0.3.0', releaseDate: '2026-12-21', releaseNotes: '<ul><li>Maps can be zoomed</li><li>Faster import</li></ul>' })
    const { updater, events } = make(engine)
    const result = await updater.check()
    expect(result.upToDate).toBe(false)
    expect(result.changes.map((c) => c.title)).toEqual(['Maps can be zoomed', 'Faster import'])
    await updater.update()
    expect(events.filter((e) => e.type === 'log').map((e) => (e as { line: string }).line)).toContain('Downloaded 50%')
    expect(events.at(-1)).toMatchObject({ type: 'done', restarting: true })
    vi.advanceTimersByTime(2000)
    expect(engine.installs).toEqual([[true, true]])
    vi.useRealTimers()
  })

  it('refuses to update before a check, and when running with npm run dev', async () => {
    const { updater, events } = make(fakeEngine({ version: '0.3.0' }))
    await updater.update()
    expect(events).toEqual([{ type: 'error', message: 'Press Check for updates first.' }])
    await expect(make(fakeEngine({ version: '0.3.0' }), false).updater.check()).rejects.toThrow(/npm run dev/)
  })

  it('explains failures in plain words', async () => {
    const { updater } = make(fakeEngine({ version: '0.3.0' }, { fail: 'net::ERR_INTERNET_DISCONNECTED' }))
    await expect(updater.check()).rejects.toThrow(/internet connection/)
    expect(explainReleaseFailure('HttpError: 404 Cannot find latest.yml')).toMatch(/no downloadable release/)
    expect(releaseChanges({ version: '1.0.0', releaseNotes: null })).toEqual([{ hash: '1.0.0', title: 'Worldkeeper 1.0.0', date: '' }])
  })
})
