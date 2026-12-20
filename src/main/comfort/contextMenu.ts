import { Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions } from 'electron'
import { IPC_EVENTS } from '@shared/ipc'

/**
 * The right-click menu: spelling suggestions for a misspelt word (Windows'
 * own spellchecker, the same one Word and Edge use), "Add to dictionary",
 * Cut / Copy / Paste / Select all, and "Read aloud" for selected text.
 *
 * Built from plain data first (menuSpec) so it can be tested without Electron.
 */

export interface MenuSpecItem {
  id: string
  label?: string
  separator?: boolean
  enabled?: boolean
  bold?: boolean
}

type Params = Pick<ContextMenuParams, 'isEditable' | 'selectionText' | 'misspelledWord' | 'dictionarySuggestions' | 'editFlags'>

export function menuSpec(params: Params): MenuSpecItem[] {
  const items: MenuSpecItem[] = []
  const selected = params.selectionText.trim()
  if (params.isEditable && params.misspelledWord) {
    const suggestions = params.dictionarySuggestions.slice(0, 6)
    if (suggestions.length === 0) items.push({ id: 'no-suggestions', label: 'No spelling suggestions', enabled: false })
    for (const word of suggestions) items.push({ id: `suggest:${word}`, label: word, bold: true })
    items.push({ id: 'add-word', label: `Add "${params.misspelledWord}" to dictionary` })
    items.push({ id: 'sep-1', separator: true })
  }
  if (params.isEditable) {
    items.push({ id: 'cut', label: 'Cut', enabled: params.editFlags.canCut && selected.length > 0 })
    items.push({ id: 'copy', label: 'Copy', enabled: params.editFlags.canCopy && selected.length > 0 })
    items.push({ id: 'paste', label: 'Paste', enabled: params.editFlags.canPaste })
    items.push({ id: 'select-all', label: 'Select all' })
  } else if (selected) {
    items.push({ id: 'copy', label: 'Copy' })
  }
  if (selected) {
    items.push({ id: 'sep-2', separator: true })
    items.push({ id: 'read-aloud', label: 'Read aloud' })
  }
  return items
}

export function attachContextMenu(win: BrowserWindow): void {
  const wc = win.webContents
  wc.on('context-menu', (_event, params) => {
    const spec = menuSpec(params)
    if (spec.length === 0) return
    const template: MenuItemConstructorOptions[] = spec.map((item) => {
      if (item.separator) return { type: 'separator' }
      const base: MenuItemConstructorOptions = { label: item.label, enabled: item.enabled ?? true }
      if (item.id.startsWith('suggest:')) return { ...base, click: () => wc.replaceMisspelling(item.id.slice(8)) }
      switch (item.id) {
        case 'add-word':
          return { ...base, click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) }
        case 'cut':
          return { ...base, role: 'cut' }
        case 'copy':
          return { ...base, role: 'copy' }
        case 'paste':
          return { ...base, role: 'paste' }
        case 'select-all':
          return { ...base, role: 'selectAll' }
        case 'read-aloud':
          return { ...base, click: () => wc.send(IPC_EVENTS.readAloud, params.selectionText) }
        default:
          return base
      }
    })
    Menu.buildFromTemplate(template).popup({ window: win })
  })
}
