import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRight, CalendarClock, ChevronDown, ChevronUp, History, MapPin, MessageSquareQuote, Pencil, Plus, Search, X } from 'lucide-react'
import type { MemoryFields, MemoryKind, TimelineChange, TimelineEntry, TimelineEvent, TimelineSource, TimelineView } from '@shared/types'
import { api, call } from '../api'
import type { Notify } from '../components/Toasts'
import { MemoryEditorDialog, type NameLists } from '../components/MemoryEditorDialog'
import { MemoryHistoryDialog } from '../components/MemoryHistoryDialog'
import '../styles/timeline.css'

type Show = 'all' | 'events' | 'changes'
/** '' = every chat, 'none' = things not from a chat (added by you or imported), otherwise a chat id. */
type ChatFilter = string

/** Does this entry mention the search text anywhere? */
function matches(e: TimelineEntry, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const texts =
    e.type === 'event'
      ? [e.title, e.description, e.when, e.place ?? '', ...e.participants]
      : [e.subject, e.key, e.value, e.previous ?? '']
  return [...texts, ...e.sources.map((s) => s.excerpt)].some((t) => t.toLowerCase().includes(q))
}

/** The story so far, in order: what happened, and how the world changed along the way. */
export function TimelineScreen({ notify }: { notify: Notify }) {
  const [timeline, setTimeline] = useState<TimelineView | null>(null)
  const [names, setNames] = useState<NameLists>({ characters: [], places: [], factions: [] })
  const [show, setShow] = useState<Show>('all')
  const [chat, setChat] = useState<ChatFilter>('')
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<{ id?: string; initial?: MemoryFields } | null>(null)
  const [historyOf, setHistoryOf] = useState<{ kind: MemoryKind; id: string; title: string } | null>(null)
  const [moving, setMoving] = useState(false)

  const reload = useCallback(() => {
    void Promise.all([call(api.getTimeline()), call(api.getWorldMemory())])
      .then(([t, w]) => {
        setTimeline(t)
        setNames({
          characters: w.characters.map((r) => r.title),
          places: w.locations.map((r) => r.title),
          factions: w.factions.map((r) => r.title)
        })
      })
      .catch((e: Error) => notify(e.message, 'error'))
  }, [notify])
  useEffect(reload, [reload])

  const entries = useMemo(() => timeline?.entries ?? [], [timeline])
  const events = useMemo(() => entries.filter((e): e is TimelineEvent => e.type === 'event'), [entries])
  const filtering = show !== 'all' || chat !== '' || query.trim() !== ''
  const visible = entries.filter(
    (e) =>
      (show === 'all' || (show === 'events' ? e.type === 'event' : e.type === 'change')) &&
      (chat === '' || (chat === 'none' ? e.chatIds.length === 0 : e.chatIds.includes(chat))) &&
      matches(e, query)
  )

  if (!timeline) return <div className="screen" />
  const changeCount = entries.length - events.length

  const startEdit = async (e: TimelineEvent) => {
    try {
      setEditor({ id: e.id, initial: await call(api.getMemoryFields('event', e.id)) })
    } catch (err) {
      notify((err as Error).message, 'error')
    }
  }
  // Errors are shown inside the dialog, so they are not caught here.
  const save = async (fields: MemoryFields) => {
    if (!editor) return
    if (editor.id) {
      await call(api.editMemory('event', editor.id, fields))
      notify('Saved. The old version is kept in History.')
    } else {
      await call(api.addMemory('event', fields))
      notify('Added to the end of the timeline. Use the arrows to move it.')
    }
    setEditor(null)
    reload()
  }
  const move = async (e: TimelineEvent, direction: 'earlier' | 'later') => {
    if (moving) return
    setMoving(true)
    try {
      await call(api.moveEvent(e.id, direction))
      reload()
    } catch (err) {
      notify((err as Error).message, 'error')
    } finally {
      setMoving(false)
    }
  }
  const useVersion = async (fields: MemoryFields) => {
    if (!historyOf) return
    await call(api.editMemory(historyOf.kind, historyOf.id, fields))
    setHistoryOf(null)
    notify('That version is now the current one. Nothing was erased.')
    reload()
  }

  // A heading before the changes that came before any event.
  const firstEventIndex = visible.findIndex((e) => e.type === 'event')
  const startCount = firstEventIndex === -1 ? visible.length : firstEventIndex

  return (
    <div className="screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">Story</p>
          <h1>Timeline</h1>
          <p className="muted">
            What happened in this world, in story order, and how the world changed along the way. Everything here comes
            from World memory.
          </p>
        </div>
        <div className="screen-header-actions">
          <div className="search">
            <Search size={14} />
            <input placeholder="Search the timeline" value={query} onChange={(e) => setQuery(e.target.value)} />
            {query && (
              <button className="icon-button tiny" title="Clear search" onClick={() => setQuery('')}>
                <X size={12} />
              </button>
            )}
          </div>
          <button className="button primary" onClick={() => setEditor({})}>
            <Plus size={14} /> Add event
          </button>
        </div>
      </header>

      {entries.length > 0 && (
        <div className="tl-filters">
          <div className="segmented" role="group" aria-label="Show">
            {(
              [
                ['all', 'Everything'],
                ['events', `Events ${events.length}`],
                ['changes', `World changes ${changeCount}`]
              ] as Array<[Show, string]>
            ).map(([key, label]) => (
              <button key={key} className={`segment${show === key ? ' active' : ''}`} onClick={() => setShow(key)}>
                {label}
              </button>
            ))}
          </div>
          <select className="input tl-chat-select" value={chat} onChange={(e) => setChat(e.target.value)} title="Which chat">
            <option value="">All chats</option>
            {timeline.chats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
            <option value="none">Not from a chat (added by you or imported)</option>
          </select>
          {filtering && (
            <button
              className="button small"
              onClick={() => {
                setShow('all')
                setChat('')
                setQuery('')
              }}
            >
              Show everything
            </button>
          )}
        </div>
      )}

      {entries.length === 0 && (
        <div className="empty-state">
          <CalendarClock size={28} />
          <h2>Nothing on the timeline yet</h2>
          <p>
            Events and world-state changes appear here once they are saved: approve them in Memory review, or add an
            event yourself with the Add event button.
          </p>
        </div>
      )}
      {entries.length > 0 && visible.length === 0 && <p className="muted">Nothing on the timeline matches.</p>}
      {filtering && visible.length > 0 && (
        <p className="hint">Showing part of the timeline. Reordering is off until you show everything again.</p>
      )}

      {visible.length > 0 && (
        <ol className="timeline">
          {startCount > 0 && (
            <li className="tl-heading">
              <span>From the start</span>
            </li>
          )}
          {visible.map((e) => {
            if (e.type === 'change')
              return (
                <ChangeItem
                  key={`c-${e.id}`}
                  change={e}
                  onHistory={() => setHistoryOf({ kind: 'world_state', id: e.currentId, title: `${e.subject}: ${e.key}` })}
                  onFind={setQuery}
                />
              )
            const index = events.indexOf(e)
            return (
              <EventItem
                key={`e-${e.id}`}
                event={e}
                number={index + 1}
                canEarlier={!filtering && !moving && index > 0}
                canLater={!filtering && !moving && index < events.length - 1}
                onMove={(d) => void move(e, d)}
                onEdit={() => void startEdit(e)}
                onHistory={() => setHistoryOf({ kind: 'event', id: e.id, title: e.title })}
                onFind={setQuery}
              />
            )
          })}
          <li className="tl-heading tl-now">
            <span>Now</span>
          </li>
        </ol>
      )}

      {editor && (
        <MemoryEditorDialog kind="event" initial={editor.initial} names={names} onSave={save} onClose={() => setEditor(null)} />
      )}
      {historyOf && (
        <MemoryHistoryDialog
          kind={historyOf.kind}
          id={historyOf.id}
          title={historyOf.title}
          onUseVersion={useVersion}
          onClose={() => setHistoryOf(null)}
        />
      )}
    </div>
  )
}

function EventItem({
  event: e,
  number,
  canEarlier,
  canLater,
  onMove,
  onEdit,
  onHistory,
  onFind
}: {
  event: TimelineEvent
  number: number
  canEarlier: boolean
  canLater: boolean
  onMove: (direction: 'earlier' | 'later') => void
  onEdit: () => void
  onHistory: () => void
  onFind: (text: string) => void
}) {
  return (
    <li className="tl-item tl-event">
      <div className="tl-when" title={e.when ? 'In-world time' : undefined}>
        {e.when}
      </div>
      <div className="tl-rail">
        <span className="tl-dot">{number}</span>
      </div>
      <article className="record tl-card">
        <div className="record-head">
          <h3>{e.title}</h3>
          {e.edited && <span className="pill subtle">edited</span>}
          <span className="record-actions">
            <button className="icon-button tiny" disabled={!canEarlier} onClick={() => onMove('earlier')} title="Move earlier in the story">
              <ChevronUp size={14} />
            </button>
            <button className="icon-button tiny" disabled={!canLater} onClick={() => onMove('later')} title="Move later in the story">
              <ChevronDown size={14} />
            </button>
            <button className="icon-button tiny" onClick={onHistory} title="See earlier versions">
              <History size={13} />
            </button>
            <button className="icon-button tiny" onClick={onEdit} title="Edit this event">
              <Pencil size={13} />
            </button>
          </span>
        </div>
        {(e.place || e.participants.length > 0) && (
          <div className="tl-meta">
            {e.place && (
              <button className="pill clickable" onClick={() => onFind(e.place!)} title={`Show everything at ${e.place}`}>
                <MapPin size={11} /> {e.place}
              </button>
            )}
            {e.participants
              .filter((n) => n !== e.place)
              .map((n) => (
                <button key={n} className="pill clickable" onClick={() => onFind(n)} title={`Show everything with ${n}`}>
                  {n}
                </button>
              ))}
          </div>
        )}
        {e.description && <p className="record-body">{e.description}</p>}
        <Sources sources={e.sources} />
      </article>
    </li>
  )
}

function ChangeItem({ change: c, onHistory, onFind }: { change: TimelineChange; onHistory: () => void; onFind: (text: string) => void }) {
  const from = c.sources.find((s) => !s.byYou)
  const byYou = c.sources.some((s) => s.byYou)
  return (
    <li className="tl-item tl-change">
      <div className="tl-when" />
      <div className="tl-rail">
        <span className="tl-diamond" />
      </div>
      <div className="tl-change-card">
        <div className="tl-change-line">
          <button className="tl-subject" onClick={() => onFind(c.subject === 'The world' ? c.key : c.subject)} title="Show everything about this">
            {c.subject}
          </button>
          <span className="tl-key">{c.key}</span>
          {c.previous !== null ? (
            <>
              <span className="tl-old">{c.previous}</span>
              <ArrowRight size={12} className="tl-arrow" />
              <span className="tl-new">{c.value}</span>
            </>
          ) : (
            <>
              <span className="muted small">set to</span>
              <span className="tl-new">{c.value}</span>
            </>
          )}
          {c.isCurrent ? <span className="pill subtle">now</span> : <span className="muted small">changed again later</span>}
          <button className="icon-button tiny tl-change-history" onClick={onHistory} title="See every value this fact has had">
            <History size={12} />
          </button>
        </div>
        {(from || byYou) && (
          <p className="tl-change-source muted small">
            {from ? (
              <>
                <MessageSquareQuote size={12} /> {from.excerpt && <span className="proposal-quote">“{from.excerpt}”</span>}{' '}
                {sourcePlace(from)}
              </>
            ) : (
              <>
                <Pencil size={11} /> Set by you
              </>
            )}
          </p>
        )}
      </div>
    </li>
  )
}

function sourcePlace(s: TimelineSource): string {
  if (s.conversationTitle) return `in “${s.conversationTitle}”`
  if (s.importName) return `imported from ${s.importName}`
  return ''
}

function Sources({ sources }: { sources: TimelineSource[] }) {
  if (sources.length === 0) return null
  return (
    <div className="record-sources">
      {sources.map((s, i) =>
        s.byYou ? (
          <div key={i} className="proposal-source">
            <Pencil size={13} />
            <span className="muted small">{s.excerpt || 'Added by you'}</span>
          </div>
        ) : (
          <div key={i} className="proposal-source">
            <MessageSquareQuote size={14} />
            {s.excerpt && <span className="proposal-quote">“{s.excerpt}”</span>}
            <span className="muted small">{sourcePlace(s)}</span>
          </div>
        )
      )}
    </div>
  )
}
