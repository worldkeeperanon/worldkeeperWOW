import { readFileSync, writeFileSync } from 'node:fs'
import type { BrowserWindow, Rectangle } from 'electron'
import { writeFileAtomic } from '../fileUtils'

/**
 * Remembers where the window was, how big it was, whether it was maximised and how
 * far it was zoomed (Ctrl + / Ctrl −), in windowState.json next to settings.json.
 * Nothing about any world is stored here.
 */
export interface WindowState {
  bounds: Rectangle | null
  maximized: boolean
  /** Electron zoom level: 0 = 100%, each step is about 10% (see ZOOM_STEPS). */
  zoomLevel: number
}

export const DEFAULT_WINDOW_STATE: WindowState = { bounds: null, maximized: false, zoomLevel: 0 }

/** The zoom steps Ctrl + and Ctrl − go through, in percent. */
export const ZOOM_STEPS = [67, 75, 80, 90, 100, 110, 125, 150, 175, 200] as const

/** Electron's zoom level for a percentage (100% = 0; each level is ×1.2). */
export function levelForPercent(percent: number): number {
  return Math.log(percent / 100) / Math.log(1.2)
}

/** The percentage for an Electron zoom level, rounded to a whole number. */
export function percentForLevel(level: number): number {
  return Math.round(Math.pow(1.2, level) * 100)
}

/** The next zoom step up (+1) or down (-1) from the current percentage. */
export function nextZoomPercent(current: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((p) => p > current + 0.5) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
  return [...ZOOM_STEPS].reverse().find((p) => p < current - 0.5) ?? ZOOM_STEPS[0]
}

/** Reads windowState.json. Anything missing or broken falls back to the defaults. */
export function loadWindowState(filePath: string): WindowState {
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<WindowState>
    const b = raw.bounds
    const bounds =
      b && [b.x, b.y, b.width, b.height].every((n) => typeof n === 'number' && Number.isFinite(n)) && b.width >= 400 && b.height >= 300
        ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }
        : null
    const zoom = typeof raw.zoomLevel === 'number' && Number.isFinite(raw.zoomLevel) ? raw.zoomLevel : 0
    return {
      bounds,
      maximized: raw.maximized === true,
      zoomLevel: Math.min(levelForPercent(ZOOM_STEPS[ZOOM_STEPS.length - 1]), Math.max(levelForPercent(ZOOM_STEPS[0]), zoom))
    }
  } catch {
    return { ...DEFAULT_WINDOW_STATE }
  }
}

/**
 * True when at least a good part of the window would be on one of the screens.
 * (A screen that was unplugged would otherwise leave the window out of sight.)
 */
export function isVisibleOnScreens(bounds: Rectangle, screens: Rectangle[]): boolean {
  return screens.some((s) => {
    const w = Math.min(bounds.x + bounds.width, s.x + s.width) - Math.max(bounds.x, s.x)
    const h = Math.min(bounds.y + bounds.height, s.y + s.height) - Math.max(bounds.y, s.y)
    return w >= 200 && h >= 120
  })
}

/** Keeps windowState.json up to date while the window is moved, resized or zoomed. */
export class WindowStateKeeper {
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly filePath: string,
    public state: WindowState
  ) {}

  /** Follows the window: saves (a moment after) every move, resize and maximise. */
  track(win: BrowserWindow): void {
    const remember = () => {
      if (win.isDestroyed()) return
      this.state.maximized = win.isMaximized()
      // While maximised, keep the normal size, so un-maximising later goes back to it.
      if (!win.isMaximized() && !win.isMinimized() && !win.isFullScreen()) this.state.bounds = win.getBounds()
      this.saveSoon()
    }
    win.on('resize', remember)
    win.on('move', remember)
    win.on('maximize', remember)
    win.on('unmaximize', remember)
    win.on('close', () => {
      remember()
      // The app is closing, so this one is written straight away.
      if (this.timer) clearTimeout(this.timer)
      this.timer = null
      try {
        writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8')
      } catch (error) {
        console.warn('Could not save the window size:', error)
      }
    })
  }

  setZoomLevel(level: number): void {
    this.state.zoomLevel = level
    this.saveSoon()
  }

  private saveSoon(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.saveNow(), 500)
  }

  async saveNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    try {
      await writeFileAtomic(this.filePath, JSON.stringify(this.state, null, 2))
    } catch (error) {
      console.warn('Could not save the window size:', error)
    }
  }
}
