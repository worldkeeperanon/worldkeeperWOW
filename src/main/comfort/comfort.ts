import { BrowserWindow, Notification, screen } from 'electron'
import { IPC, IPC_EVENTS } from '@shared/ipc'
import type { ReplyAlert } from '@shared/types'
import {
  isVisibleOnScreens,
  levelForPercent,
  nextZoomPercent,
  percentForLevel,
  type WindowStateKeeper
} from './windowState'

type Handle = <A extends unknown[], T>(channel: string, fn: (...args: A) => Promise<T> | T) => void

/**
 * Little comforts for the window itself:
 *  - it opens where you left it, at the same size (and maximised if it was),
 *  - Ctrl + / Ctrl − / Ctrl 0 zoom the whole app, and the zoom is remembered,
 *  - when a reply finishes while you are in another window, the taskbar button
 *    blinks (or a quiet Windows notification shows, if you picked that).
 */

/** Size and place for a new window: the remembered ones if they still fit on a screen. */
export function windowPlacement(keeper: WindowStateKeeper): { width: number; height: number; x?: number; y?: number } {
  const b = keeper.state.bounds
  if (b && isVisibleOnScreens(b, screen.getAllDisplays().map((d) => d.workArea))) return { ...b }
  return { width: 1280, height: 820 }
}

/** Hooks the remembered state and the zoom keys up to the main window. */
export function attachWindowComforts(win: BrowserWindow, keeper: WindowStateKeeper): void {
  keeper.track(win)
  win.once('ready-to-show', () => {
    if (keeper.state.maximized) win.maximize()
  })
  const applyZoom = () => win.webContents.setZoomLevel(keeper.state.zoomLevel)
  win.webContents.on('did-finish-load', applyZoom)

  const setZoom = (percent: number) => {
    const level = percent === 100 ? 0 : levelForPercent(percent)
    keeper.setZoomLevel(level)
    win.webContents.setZoomLevel(level)
    win.webContents.send(IPC_EVENTS.zoomChanged, percentForLevel(level))
  }

  // Zoom keys are handled here (not in the page), so they work on every screen
  // and replace Electron's own zoom keys, which forget the zoom on restart.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return
    const current = percentForLevel(win.webContents.getZoomLevel())
    if (input.key === '=' || input.key === '+' || input.code === 'NumpadAdd') {
      event.preventDefault()
      setZoom(nextZoomPercent(current, 1))
    } else if (input.key === '-' || input.key === '_' || input.code === 'NumpadSubtract') {
      event.preventDefault()
      setZoom(nextZoomPercent(current, -1))
    } else if (input.key === '0' || input.code === 'Numpad0') {
      event.preventDefault()
      setZoom(100)
    }
  })

  // The blinking stops once you come back to the window.
  win.on('focus', () => win.flashFrame(false))
}

/** The renderer tells the main process when a reply is finished (see ChatView). */
export function registerComfortIpc(handle: Handle, getAlert: () => ReplyAlert): void {
  handle(IPC.replyFinished, (title: string, preview: string) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
    if (!win || win.isFocused()) return false
    const alert = getAlert()
    if (alert === 'off') return false
    win.flashFrame(true)
    if (alert === 'notification' && Notification.isSupported()) {
      const note = new Notification({
        title: String(title || 'Worldkeeper').slice(0, 80),
        body: String(preview || 'The narrator has finished writing.').slice(0, 180),
        silent: true
      })
      note.on('click', () => {
        if (win.isDestroyed()) return
        if (win.isMinimized()) win.restore()
        win.focus()
      })
      note.show()
    }
    return true
  })
}
