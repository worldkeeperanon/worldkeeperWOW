import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isVisibleOnScreens,
  levelForPercent,
  loadWindowState,
  nextZoomPercent,
  percentForLevel
} from '../src/main/comfort/windowState'

describe('window state', () => {
  const file = (content: string) => {
    const path = join(mkdtempSync(join(tmpdir(), 'wk-win-')), 'windowState.json')
    writeFileSync(path, content)
    return path
  }

  it('falls back to defaults when the file is missing or broken', () => {
    expect(loadWindowState(join(tmpdir(), 'does-not-exist-wk.json'))).toEqual({ bounds: null, maximized: false, zoomLevel: 0 })
    expect(loadWindowState(file('{not json'))).toEqual({ bounds: null, maximized: false, zoomLevel: 0 })
  })

  it('reads saved bounds, maximised and zoom, and drops nonsense', () => {
    const s = loadWindowState(file(JSON.stringify({ bounds: { x: 10, y: 20, width: 1600, height: 900 }, maximized: true, zoomLevel: 1 })))
    expect(s).toEqual({ bounds: { x: 10, y: 20, width: 1600, height: 900 }, maximized: true, zoomLevel: 1 })
    const bad = loadWindowState(file(JSON.stringify({ bounds: { x: 'a', y: 0, width: 10, height: 10 }, zoomLevel: 99 })))
    expect(bad.bounds).toBeNull()
    expect(percentForLevel(bad.zoomLevel)).toBe(200) // clamped to the biggest step
  })

  it('only reuses a position that is still on a screen', () => {
    const screens = [{ x: 0, y: 0, width: 2560, height: 1400 }]
    expect(isVisibleOnScreens({ x: 100, y: 100, width: 1280, height: 820 }, screens)).toBe(true)
    // A second screen that was unplugged:
    expect(isVisibleOnScreens({ x: 3000, y: 100, width: 1280, height: 820 }, screens)).toBe(false)
  })

  it('steps through zoom levels', () => {
    expect(percentForLevel(levelForPercent(125))).toBe(125)
    expect(nextZoomPercent(100, 1)).toBe(110)
    expect(nextZoomPercent(100, -1)).toBe(90)
    expect(nextZoomPercent(200, 1)).toBe(200)
    expect(nextZoomPercent(67, -1)).toBe(67)
    expect(nextZoomPercent(104, 1)).toBe(110) // an odd zoom snaps to the next step
  })
})
