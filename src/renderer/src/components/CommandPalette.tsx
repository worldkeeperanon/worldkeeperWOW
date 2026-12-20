import { useEffect, useMemo, useRef, useState } from 'react'
import { CornerDownLeft, Globe2, MessagesSquare, Palette, Search, Compass } from 'lucide-react'
import type { ConversationSummary, ThemeName, UniverseSummary } from '@shared/types'
import { api, call } from '../api'
import { THEMES } from '../theme'
import type { View } from './Sidebar'
import { matches } from '@shared/paletteMatch'

export interface PaletteItem {
  id: string
  group: 'Go to' | 'Chats' | 'Universes' | 'Themes'
  label: string
  hint?: string
  run: () => void
}

interface Props {
  universeOpen: boolean
  openUniverseId: string | null
  onClose: () => void
  onNavigate: (view: View, memoryTab?: string) => void
  onOpenChat: (conversationId: string) => void
  onOpenUniverse: (id: string) => void
  onTheme: (theme: ThemeName) => void
}

const SCREENS: Array<{ view: View; label: string; tab?: string; needsUniverse?: boolean; words?: string }> = [
  { view: 'library', label: 'Library', words: 'universes worlds' },
  { view: 'personas', label: 'Personas', words: 'me my characters' },
  { view: 'settings', label: 'Settings', words: 'options ai connection theme backups updates' },
  { view: 'universe', label: 'Overview', needsUniverse: true },
  { view: 'narrator', label: 'Narrator', needsUniverse: true, words: 'world lore style' },
  { view: 'chats', label: 'Conversations', needsUniverse: true, words: 'chats stories' },
  { view: 'review', label: 'Memory review', needsUniverse: true, words: 'suggestions approve' },
  { view: 'memory', label: 'World memory', needsUniverse: true },
  { view: 'memory', label: 'Characters', tab: 'characters', needsUniverse: true },
  { view: 'memory', label: 'Locations', tab: 'locations', needsUniverse: true, words: 'places' },
  { view: 'memory', label: 'Factions', tab: 'factions', needsUniverse: true, words: 'groups' },
  { view: 'memory', label: 'Lore', tab: 'lore', needsUniverse: true },
  { view: 'memory', label: 'Story threads', tab: 'threads', needsUniverse: true, words: 'plot hooks' },
  { view: 'timeline', label: 'Timeline', needsUniverse: true, words: 'events history' },
  { view: 'web', label: 'Relationship web', needsUniverse: true, words: 'relationships graph map who knows bonds' },
  { view: 'map', label: 'Map', needsUniverse: true, words: 'world map pins places' },
  { view: 'calendar', label: 'Calendar', needsUniverse: true, words: 'date time festivals days' },
  { view: 'rumours', label: 'Rumours', needsUniverse: true, words: 'gossip news board' },
  { view: 'gallery', label: 'CG gallery', needsUniverse: true, words: 'pictures images' }
]

/** Ctrl+K: type to jump to any screen, chat or universe, or switch theme. */
export function CommandPalette(props: Props) {
  const [query, setQuery] = useState('')
  const [chats, setChats] = useState<ConversationSummary[]>([])
  const [universes, setUniverses] = useState<UniverseSummary[]>([])
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (props.universeOpen)
      void call(api.listConversations())
        .then(setChats)
        .catch(() => setChats([]))
    void call(api.listUniverses())
      .then(setUniverses)
      .catch(() => setUniverses([]))
  }, [props.universeOpen])

  const items = useMemo<PaletteItem[]>(() => {
    const all: PaletteItem[] = []
    for (const s of SCREENS) {
      if (s.needsUniverse && !props.universeOpen) continue
      all.push({ id: `go:${s.label}`, group: 'Go to', label: s.label, hint: s.words, run: () => props.onNavigate(s.view, s.tab) })
    }
    for (const c of chats) all.push({ id: `chat:${c.id}`, group: 'Chats', label: c.title, hint: 'chat story conversation', run: () => props.onOpenChat(c.id) })
    for (const u of universes)
      if (u.id !== props.openUniverseId)
        all.push({ id: `uni:${u.id}`, group: 'Universes', label: u.name, hint: `open universe world ${u.description ?? ''}`, run: () => props.onOpenUniverse(u.id) })
    for (const t of THEMES) all.push({ id: `theme:${t.id}`, group: 'Themes', label: `Theme: ${t.name}`, hint: 'look colours style', run: () => props.onTheme(t.id) })
    return all
  }, [chats, universes, props])

  const shown = useMemo(() => {
    const q = query.trim()
    if (!q) return items.filter((i) => i.group !== 'Themes' && i.group !== 'Universes').slice(0, 40)
    return items.filter((i) => matches(q, `${i.label} ${i.hint ?? ''} ${i.group}`)).slice(0, 40)
  }, [items, query])

  useEffect(() => setActive(0), [query])
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('.palette-item.active')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const choose = (item: PaletteItem | undefined) => {
    if (!item) return
    props.onClose()
    item.run()
  }

  const icon = (g: PaletteItem['group']) =>
    g === 'Chats' ? <MessagesSquare size={14} /> : g === 'Universes' ? <Globe2 size={14} /> : g === 'Themes' ? <Palette size={14} /> : <Compass size={14} />

  let lastGroup = ''
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={props.onClose}>
      <div className="palette" role="dialog" aria-label="Jump to" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-search">
          <Search size={16} />
          <input
            autoFocus
            value={query}
            placeholder="Jump to a screen, chat or universe… (try “theme”)"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActive((a) => Math.min(a + 1, shown.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive((a) => Math.max(a - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                choose(shown[active])
              } else if (e.key === 'Escape') {
                e.preventDefault()
                props.onClose()
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list" ref={listRef}>
          {shown.length === 0 && <div className="palette-empty muted small">Nothing matches “{query}”.</div>}
          {shown.map((item, i) => {
            const head = item.group !== lastGroup ? <div className="palette-group">{item.group}</div> : null
            lastGroup = item.group
            return (
              <div key={item.id}>
                {head}
                <button
                  className={`palette-item${i === active ? ' active' : ''}`}
                  onMouseMove={() => setActive(i)}
                  onClick={() => choose(item)}
                >
                  {icon(item.group)}
                  <span className="palette-label">{item.label}</span>
                  {i === active && <CornerDownLeft size={13} className="palette-enter" />}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
