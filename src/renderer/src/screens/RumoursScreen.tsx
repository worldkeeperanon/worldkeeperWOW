import { useCallback, useEffect, useState } from 'react'
import { Check, Ear, Loader2, Megaphone, Newspaper, Pencil, Plus, RotateCcw, Trash2, Wind, X } from 'lucide-react'
import type { CalendarConfig } from '@shared/calendar'
import { formatDate } from '@shared/calendar'
import type { ConversationSummary, MemoryProposalView, RumourBoardView, RumourInput, RumourTruth, RumourView } from '@shared/types'
import { api, call } from '../api'
import { Modal } from '../components/Modal'
import type { Notify } from '../components/Toasts'
import '../styles/world.css'

const TRUTH_LABELS: Record<RumourTruth, string> = {
  true: 'true',
  exaggerated: 'exaggerated',
  false: 'false',
  unknown: 'nobody knows'
}

/**
 * The rumour board: gossip and news going round the world, mostly about what you did.
 * "Listen for rumours" asks the AI for new ones about a chat; you keep the ones you
 * like. The narrator lets characters bring them up.
 */
export function RumoursScreen({ notify, onPendingChanged }: { notify: Notify; onPendingChanged?: () => void }) {
  const [board, setBoard] = useState<RumourBoardView | null>(null)
  const [chats, setChats] = useState<ConversationSummary[]>([])
  const [chatId, setChatId] = useState('')
  const [show, setShow] = useState<'active' | 'faded'>('active')
  const [listening, setListening] = useState(false)
  const [editing, setEditing] = useState<{ rumour?: RumourView } | null>(null)
  const [calendar, setCalendar] = useState<CalendarConfig | null>(null)

  const reload = useCallback(() => {
    void call(api.getRumours())
      .then(setBoard)
      .catch((e: Error) => notify(e.message, 'error'))
  }, [notify])
  useEffect(reload, [reload])
  useEffect(() => {
    void call(api.listConversations())
      .then((list) => {
        const live = list.filter((c) => !c.deletedAt)
        setChats(live)
        if (live[0]) setChatId((id) => id || live[0].id)
      })
      .catch(() => {})
    void call(api.getCalendar())
      .then((v) => setCalendar(v.config.configured ? v.config : null))
      .catch(() => {})
  }, [])

  const listen = async () => {
    if (!chatId) return
    setListening(true)
    try {
      const r = await call(api.listenForRumours(chatId))
      notify(r.created ? `${r.created} new rumour${r.created === 1 ? '' : 's'} to look at.` : 'Nothing new was heard. Try again after more story.')
      reload()
      onPendingChanged?.()
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setListening(false)
    }
  }

  const decide = async (p: MemoryProposalView, keep: boolean) => {
    try {
      if (keep) await call(api.approveProposal(p.id))
      else await call(api.rejectProposal(p.id))
      reload()
      onPendingChanged?.()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn()
      if (done) notify(done)
      reload()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  if (!board) return <div className="screen" />
  const inChat = (r: { conversationId: string | null }) => !chatId || r.conversationId === chatId || r.conversationId === null
  const pending = board.pending.filter((p) => !chatId || p.conversationId === chatId)
  const rumours = board.rumours.filter((r) => r.status === show && inChat(r))
  const fadedCount = board.rumours.filter((r) => r.status === 'faded' && inChat(r)).length

  return (
    <div className="screen rumours-screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">World</p>
          <h1>Rumours</h1>
          <p className="muted">
            What people are saying: gossip and news that react to your story. The narrator lets characters bring them up,
            believe them or argue about them.
          </p>
        </div>
        <div className="screen-header-actions">
          <button className="button" onClick={() => setEditing({})}>
            <Plus size={14} /> Add one
          </button>
          <button className="button primary" disabled={!chatId || listening} onClick={() => void listen()} title="Ask the AI what people are saying about this chat's recent story">
            {listening ? <Loader2 size={14} className="spin" /> : <Ear size={14} />} {listening ? 'Listening…' : 'Listen for rumours'}
          </button>
        </div>
      </header>

      <div className="tl-filters">
        <select className="input tl-chat-select" value={chatId} onChange={(e) => setChatId(e.target.value)} aria-label="Chat">
          <option value="">All chats</option>
          {chats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <div className="segmented" role="group" aria-label="Show">
          <button className={`segment${show === 'active' ? ' active' : ''}`} onClick={() => setShow('active')}>
            Going round
          </button>
          <button className={`segment${show === 'faded' ? ' active' : ''}`} onClick={() => setShow('faded')}>
            Faded {fadedCount > 0 ? fadedCount : ''}
          </button>
        </div>
      </div>

      {pending.length > 0 && (
        <section className="rumour-pending">
          <h2>
            <Ear size={16} /> Just heard <span className="muted small">Keep the ones you like; the rest are thrown away.</span>
          </h2>
          <div className="rumour-board">
            {pending.map((p) => (
              <article key={p.id} className="rumour-note pending">
                <RumourKind kind={p.fields.type === 'news' ? 'news' : 'rumour'} />
                <p className="rumour-headline">{p.fields.headline}</p>
                {p.fields.details && <p className="rumour-details">{p.fields.details}</p>}
                <div className="rumour-meta">
                  {p.fields.heard_at && <span>at {p.fields.heard_at}</span>}
                  <span className="rumour-truth" title="Only the narrator is told this">
                    {TRUTH_LABELS[(p.fields.truth as RumourTruth) || 'unknown'] ?? 'nobody knows'}
                  </span>
                </div>
                <div className="rumour-actions">
                  <button className="button small primary" onClick={() => void decide(p, true)}>
                    <Check size={13} /> Keep
                  </button>
                  <button className="button small" onClick={() => void decide(p, false)}>
                    <X size={13} /> Throw away
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {rumours.length === 0 && pending.length === 0 && (
        <div className="empty-state">
          <Megaphone size={28} />
          <h2>{show === 'active' ? 'Nothing going round yet' : 'No faded rumours'}</h2>
          {show === 'active' && (
            <p>
              Press <b>Listen for rumours</b> to hear what people are saying about a chat's story, or add one yourself.
            </p>
          )}
        </div>
      )}

      {rumours.length > 0 && (
        <div className="rumour-board">
          {rumours.map((r, i) => (
            <article key={r.id} className={`rumour-note${r.status === 'faded' ? ' faded' : ''}`} style={{ ['--tilt' as string]: `${((i * 37) % 7) - 3}deg` }}>
              <RumourKind kind={r.kind} />
              <p className="rumour-headline">{r.headline}</p>
              {r.details && <p className="rumour-details">{r.details}</p>}
              <div className="rumour-meta">
                {r.heardAt && <span>at {r.heardAt}</span>}
                {calendar && r.storyDay !== null && <span>{formatDate(calendar, r.storyDay, { weekday: false })}</span>}
                {!chatId && <span>{r.conversationId ? r.conversationTitle ?? 'a chat' : 'everywhere'}</span>}
                <span className="rumour-truth" title="Only the narrator is told this">
                  {TRUTH_LABELS[r.truth]}
                </span>
              </div>
              <div className="rumour-actions">
                <button className="icon-button" title="Edit" onClick={() => setEditing({ rumour: r })}>
                  <Pencil size={13} />
                </button>
                {r.status === 'active' ? (
                  <button className="icon-button" title="Let it fade: the narrator stops hearing it" onClick={() => void act(() => call(api.setRumourStatus(r.id, 'faded')))}>
                    <Wind size={13} />
                  </button>
                ) : (
                  <>
                    <button className="icon-button" title="Bring it back" onClick={() => void act(() => call(api.setRumourStatus(r.id, 'active')))}>
                      <RotateCcw size={13} />
                    </button>
                    <button className="icon-button danger" title="Delete forever" onClick={() => void act(() => call(api.purgeRumour(r.id)), 'Deleted forever.')}>
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {editing && (
        <RumourDialog
          rumour={editing.rumour}
          chats={chats}
          defaultChat={chatId}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            if (editing.rumour) await call(api.updateRumour(editing.rumour.id, input))
            else await call(api.addRumour(input))
            setEditing(null)
            reload()
          }}
        />
      )}
    </div>
  )
}

function RumourKind({ kind }: { kind: 'rumour' | 'news' }) {
  return kind === 'news' ? (
    <span className="rumour-kind news">
      <Newspaper size={12} /> News
    </span>
  ) : (
    <span className="rumour-kind">
      <Megaphone size={12} /> Rumour
    </span>
  )
}

function RumourDialog({
  rumour,
  chats,
  defaultChat,
  onClose,
  onSave
}: {
  rumour?: RumourView
  chats: ConversationSummary[]
  defaultChat: string
  onClose: () => void
  onSave: (input: RumourInput) => Promise<void>
}) {
  const [input, setInput] = useState<RumourInput>(
    rumour
      ? { kind: rumour.kind, headline: rumour.headline, details: rumour.details, heardAt: rumour.heardAt, truth: rumour.truth, conversationId: rumour.conversationId }
      : { kind: 'rumour', headline: '', details: '', heardAt: '', truth: 'unknown', conversationId: defaultChat || null }
  )
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<RumourInput>) => setInput((i) => ({ ...i, ...patch }))
  return (
    <Modal
      title={rumour ? 'Edit rumour' : 'Add a rumour'}
      onClose={onClose}
      footer={
        <>
          {error && <span className="small danger-text">{error}</span>}
          <span className="spacer" />
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={() => void onSave(input).catch((e: Error) => setError(e.message))}>
            Save
          </button>
        </>
      }
    >
      <div className="segmented" role="group">
        <button className={`segment${input.kind === 'rumour' ? ' active' : ''}`} onClick={() => set({ kind: 'rumour' })}>
          <Megaphone size={13} /> Rumour
        </button>
        <button className={`segment${input.kind === 'news' ? ' active' : ''}`} onClick={() => set({ kind: 'news' })}>
          <Newspaper size={13} /> News
        </button>
      </div>
      <label className="field">
        <span className="field-label">What people are saying</span>
        <textarea className="input" rows={2} value={input.headline} onChange={(e) => set({ headline: e.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">Details</span>
        <textarea className="input" rows={2} value={input.details} onChange={(e) => set({ details: e.target.value })} />
      </label>
      <div className="field-grid">
        <label className="field">
          <span className="field-label">Where it is heard</span>
          <input className="input" value={input.heardAt} placeholder="e.g. the tavern" onChange={(e) => set({ heardAt: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">Is it true? (narrator only)</span>
          <select className="input" value={input.truth} onChange={(e) => set({ truth: e.target.value as RumourTruth })}>
            {(Object.keys(TRUTH_LABELS) as RumourTruth[]).map((t) => (
              <option key={t} value={t}>
                {TRUTH_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!rumour && (
        <label className="field">
          <span className="field-label">Told in</span>
          <select className="input" value={input.conversationId ?? ''} onChange={(e) => set({ conversationId: e.target.value || null })}>
            <option value="">Every chat</option>
            {chats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
      )}
    </Modal>
  )
}
