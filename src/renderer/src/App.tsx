import { useCallback, useEffect, useState } from 'react'
import { configureSpeech, speak, stopSpeaking } from './speech'
import { cleanForSpeech } from '@shared/speech'
import type { AppSettings, OpenUniverseInfo } from '@shared/types'
import { api, call } from './api'
import { Sidebar, type View } from './components/Sidebar'
import { LibraryScreen } from './screens/LibraryScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { UniverseOverview } from './screens/UniverseOverview'
import { ChatsScreen } from './screens/ChatsScreen'
import { MemoryReviewScreen } from './screens/MemoryReviewScreen'
import { WorldMemoryScreen } from './screens/WorldMemoryScreen'
import { NarratorScreen } from './screens/NarratorScreen'
import { PersonasScreen } from './screens/PersonasScreen'
import { TimelineScreen } from './screens/TimelineScreen'
import { RelationshipWebScreen } from './screens/RelationshipWebScreen'
import { CgGalleryScreen } from './screens/CgGalleryScreen'
import { MapScreen } from './screens/MapScreen'
import { CalendarScreen } from './screens/CalendarScreen'
import { RumoursScreen } from './screens/RumoursScreen'
import { Toasts, useToasts } from './components/Toasts'
import { applyTheme } from './theme'
import { CommandPalette } from './components/CommandPalette'
import './styles/comfort.css'

export function App() {
  const [view, setView] = useState<View>('library')
  // Which World memory tab is showing. Kept here so the sidebar shortcuts can switch it.
  const [memoryTab, setMemoryTab] = useState('characters')
  const [openUniverse, setOpenUniverse] = useState<OpenUniverseInfo | null>(null)
  const [pendingCount, setPendingCount] = useState(0)
  // The main menu can shrink to just its icons. Saved in settings so it stays that way.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const toggleSidebar = () => {
    const next = !sidebarCollapsed
    setSidebarCollapsed(next)
    void call(api.saveSettings({ interface: { sidebarCollapsed: next } })).catch((e: Error) => toasts.push(e.message, 'error'))
  }
  const toasts = useToasts()
  /** Ctrl+K: the "Jump to" box. */
  const [paletteOpen, setPaletteOpen] = useState(false)
  /** A chat the "Jump to" box asked the Conversations screen to open (the number makes each ask new). */
  const [chatRequest, setChatRequest] = useState<{ id: string; seq: number } | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The number on "Memory review" in the sidebar.
  const refreshPending = useCallback(() => {
    void call(api.pendingProposalCount())
      .then(setPendingCount)
      .catch(() => setPendingCount(0))
  }, [])
  useEffect(() => {
    refreshPending()
  }, [openUniverse, refreshPending])

  // Scans (including automatic ones) report here when they finish.
  const notify = toasts.push
  useEffect(
    () =>
      api.onMemoryScan((event) => {
        if (event.state === 'done') refreshPending()
        if (event.automatic && !event.duringRefresh && event.state === 'done' && event.result && event.result.proposalsCreated > 0)
          notify(`Found ${event.result.proposalsCreated} new memory suggestion${event.result.proposalsCreated === 1 ? '' : 's'}. See Memory review.`)
        if (event.automatic && event.state === 'failed') notify(`Automatic memory scan failed: ${event.error}`, 'error')
      }),
    [refreshPending, notify]
  )

  // Ctrl + / Ctrl − / Ctrl 0 zoom the whole app (handled by the main process, which remembers it).
  useEffect(() => api.onZoomChanged((percent) => notify(`Zoom ${percent}%  ·  Ctrl 0 goes back to 100%`)), [notify])

  const applySettings = useCallback((settings: AppSettings) => {
    // All sizes in the stylesheet use "rem", so changing this one value scales the UI.
    document.documentElement.style.fontSize = `${settings.interface.fontSize}px`
    // Visual novel mode reads these two (styles/novel.css): its own text size and box width.
    document.documentElement.style.setProperty('--vn-scale', String(settings.interface.novelTextSize / 100))
    document.documentElement.style.setProperty('--vn-box-width', `${settings.interface.novelBoxWidth}%`)
    applyTheme(settings.interface.theme)
    configureSpeech({ voice: settings.interface.readAloudVoice, rate: settings.interface.readAloudRate })
  }, [])

  // "Read aloud" from the right-click menu; Esc stops any reading.
  useEffect(() => api.onReadAloud((text) => speak(cleanForSpeech(text))), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stopSpeaking()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // On start-up: apply settings and see whether a universe was reopened automatically.
  useEffect(() => {
    void call(api.getSettings()).then((settings) => {
      applySettings(settings)
      setSidebarCollapsed(settings.interface.sidebarCollapsed)
    })
    void call(api.getOpenUniverse()).then((info) => {
      if (info) {
        setOpenUniverse(info)
        setView('universe')
      }
    })
  }, [applySettings])

  const handleOpen = async (id: string) => {
    try {
      const info = await call(api.openUniverse(id))
      setOpenUniverse(info)
      setView('universe')
    } catch (error) {
      toasts.push((error as Error).message, 'error')
    }
  }

  const handleClose = async () => {
    try {
      await call(api.closeUniverse())
      setOpenUniverse(null)
      setView('library')
    } catch (error) {
      toasts.push((error as Error).message, 'error')
    }
  }

  return (
    <div className={`app${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      <div className="titlebar" />
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapsed={toggleSidebar}
        view={view}
        onNavigate={(next) => {
          setView(next)
          // Refresh the overview's record counts, which change as you chat.
          if (next === 'universe') void call(api.getOpenUniverse()).then((info) => info && setOpenUniverse(info))
        }}
        openUniverse={openUniverse}
        onCloseUniverse={handleClose}
        pendingCount={openUniverse ? pendingCount : 0}
        memoryTab={memoryTab}
        onOpenMemoryTab={(tab) => {
          setMemoryTab(tab)
          setView('memory')
        }}
        onOpenPalette={() => setPaletteOpen(true)}
      />
      <main className={`content${view === 'chats' ? ' content-fill' : ''}`}>
        {view === 'library' && (
          <LibraryScreen
            openUniverseId={openUniverse?.id ?? null}
            onOpen={handleOpen}
            onDeleted={(id) => {
              if (openUniverse?.id === id) {
                setOpenUniverse(null)
              }
            }}
            notify={toasts.push}
          />
        )}
        {view === 'universe' && openUniverse && (
          <UniverseOverview universe={openUniverse} onClose={handleClose} notify={toasts.push} />
        )}
        {view === 'personas' && <PersonasScreen key={openUniverse?.id ?? 'none'} openUniverse={openUniverse} notify={toasts.push} />}
        {view === 'narrator' && openUniverse && <NarratorScreen key={openUniverse.id} notify={toasts.push} />}
        {view === 'chats' && openUniverse && <ChatsScreen key={openUniverse.id} notify={toasts.push} requestedChat={chatRequest} />}
        {view === 'review' && openUniverse && (
          <MemoryReviewScreen key={openUniverse.id} notify={toasts.push} onChanged={refreshPending} />
        )}
        {view === 'memory' && openUniverse && (
          <WorldMemoryScreen key={openUniverse.id} notify={toasts.push} section={memoryTab} onSectionChange={setMemoryTab} />
        )}
        {view === 'timeline' && openUniverse && <TimelineScreen key={openUniverse.id} notify={toasts.push} />}
        {view === 'web' && openUniverse && (
          <RelationshipWebScreen key={openUniverse.id} notify={toasts.push} onOpenMemory={() => {
            setMemoryTab('relationships')
            setView('memory')
          }} />
        )}
        {view === 'map' && openUniverse && (
          <MapScreen key={openUniverse.id} notify={toasts.push} onOpenPlace={() => { setMemoryTab('locations'); setView('memory') }} />
        )}
        {view === 'calendar' && openUniverse && <CalendarScreen key={openUniverse.id} notify={toasts.push} />}
        {view === 'rumours' && openUniverse && <RumoursScreen key={openUniverse.id} notify={toasts.push} onPendingChanged={refreshPending} />}
        {view === 'gallery' && openUniverse && <CgGalleryScreen key={openUniverse.id} notify={toasts.push} />}
        {view === 'settings' && <SettingsScreen onSaved={applySettings} notify={toasts.push} />}
      </main>
      {paletteOpen && (
        <CommandPalette
          universeOpen={!!openUniverse}
          openUniverseId={openUniverse?.id ?? null}
          onClose={() => setPaletteOpen(false)}
          onNavigate={(next, tab) => {
            if (tab) setMemoryTab(tab)
            setView(next)
          }}
          onOpenChat={(id) => {
            setChatRequest({ id, seq: Date.now() })
            setView('chats')
          }}
          onOpenUniverse={(id) => void handleOpen(id)}
          onTheme={(theme) =>
            void call(api.saveSettings({ interface: { theme } }))
              .then(applySettings)
              .catch((e: Error) => toasts.push(e.message, 'error'))
          }
        />
      )}
      <Toasts items={toasts.items} onDismiss={toasts.dismiss} />
    </div>
  )
}
