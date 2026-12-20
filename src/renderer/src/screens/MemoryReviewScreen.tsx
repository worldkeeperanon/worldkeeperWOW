import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, CheckCheck, Inbox, ListX, MessageSquareQuote, Pencil, TriangleAlert, X } from 'lucide-react'
import type { MemoryFields, MemoryProposalView } from '@shared/types'
import { MEMORY_FIELDS, MEMORY_KIND_LABELS, describeFields } from '@shared/memoryFields'
import { api, call } from '../api'
import { formatRelative } from '../format'
import type { Notify } from '../components/Toasts'
import { Modal } from '../components/Modal'
import '../styles/bulk.css'

interface Props {
  notify: Notify
  /** Called after an approve or reject, so the sidebar count can update. */
  onChanged: () => void
}

/**
 * Memory review: every fact the AI suggested waits here. Nothing becomes part of the
 * world until you press Approve (optionally after editing it).
 */
export function MemoryReviewScreen({ notify, onChanged }: Props) {
  const [tab, setTab] = useState<'waiting' | 'reviewed'>('waiting')
  const [pending, setPending] = useState<MemoryProposalView[] | null>(null)
  const [reviewed, setReviewed] = useState<MemoryProposalView[]>([])
  /** Which suggestions to show: 'all', 'import:<id>' or 'chat:<id>'. */
  const [show, setShow] = useState('all')
  /** The bulk action waiting for "are you sure?". */
  const [bulk, setBulk] = useState<'approve' | 'reject' | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)

  const reload = useCallback(async () => {
    try {
      const [p, r] = await Promise.all([call(api.listProposals()), call(api.listReviewedProposals())])
      setPending(p)
      setReviewed(r)
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }, [notify])

  useEffect(() => {
    void reload()
  }, [reload])

  // New suggestions can arrive while this screen is open (from an automatic scan).
  useEffect(() => api.onMemoryScan((e) => e.state === 'done' && void reload()), [reload])

  const act = async (action: () => Promise<unknown>, message: string) => {
    try {
      await action()
      notify(message)
      await reload()
      onChanged()
    } catch (e) {
      notify((e as Error).message, 'error')
      // Warnings may have changed (for example a name is now saved), so refresh anyway.
      await reload()
    }
  }

  // Where the waiting suggestions came from, for the Show picker.
  const groups = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>()
    for (const p of pending ?? []) {
      const key = p.importId ? `import:${p.importId}` : p.conversationId ? `chat:${p.conversationId}` : null
      if (!key) continue
      const label = p.importId ? `Imported from ${p.importName ?? 'a file'}` : `From the chat “${p.conversationTitle ?? 'Untitled'}”`
      const g = map.get(key) ?? { label, count: 0 }
      g.count++
      map.set(key, g)
    }
    return [...map.entries()]
  }, [pending])
  const filter = show !== 'all' && groups.some(([key]) => key === show) ? show : 'all'
  const shown = (pending ?? []).filter(
    (p) => filter === 'all' || filter === `import:${p.importId}` || (filter === `chat:${p.conversationId}` && !p.importId)
  )
  const shownLabel = filter === 'all' ? null : groups.find(([key]) => key === filter)?.[1].label

  const runBulk = async (action: 'approve' | 'reject') => {
    setBulkBusy(true)
    try {
      const ids = shown.map((p) => p.id)
      const result = await call(action === 'approve' ? api.approveProposals(ids) : api.rejectProposals(ids))
      const n = (count: number) => `${count} suggestion${count === 1 ? '' : 's'}`
      if (action === 'reject') notify(`Rejected ${n(result.done)}.`)
      else if (result.failed === 0) notify(`Saved ${n(result.done)} to the world.`)
      else
        notify(
          `Saved ${n(result.done)} to the world. ${n(result.failed)} could not be saved and ${result.failed === 1 ? 'is' : 'are'} still waiting` +
            (result.firstError ? `, for example: ${result.firstError}` : '.'),
          result.done === 0 ? 'error' : undefined
        )
      setBulk(null)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBulkBusy(false)
      await reload()
      onChanged()
    }
  }

  return (
    <div className="screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">Memory</p>
          <h1>Memory review</h1>
          <p className="muted">
            Facts the AI found in your chats, and entries from cards and lorebooks you imported. Nothing is saved to the world until you approve it.
          </p>
        </div>
      </header>

      <div className="tabs">
        <button className={`tab${tab === 'waiting' ? ' active' : ''}`} onClick={() => setTab('waiting')}>
          Waiting {pending && pending.length > 0 && <span className="nav-badge">{pending.length}</span>}
        </button>
        <button className={`tab${tab === 'reviewed' ? ' active' : ''}`} onClick={() => setTab('reviewed')}>
          Reviewed
        </button>
      </div>

      {tab === 'waiting' && pending?.length === 0 && (
        <div className="empty-state">
          <Inbox size={28} />
          <h2>Nothing to review</h2>
          <p>
            Open a chat and press <strong>Find memories</strong>, and the AI will suggest facts from it. You can also
            switch on automatic scans in Settings.
          </p>
        </div>
      )}

      {tab === 'waiting' && pending && pending.length > 0 && (
        <div className="bulk-bar">
          <label className="bulk-show">
            <span className="muted small">Show</span>
            <select className="input" value={filter} onChange={(e) => setShow(e.target.value)}>
              <option value="all">Everything waiting ({pending.length})</option>
              {groups.map(([key, g]) => (
                <option key={key} value={key}>
                  {g.label} ({g.count})
                </option>
              ))}
            </select>
          </label>
          <span className="bulk-actions">
            <button className="button small" disabled={bulkBusy || shown.length === 0} onClick={() => setBulk('approve')}>
              <CheckCheck size={13} /> Approve all {shown.length}
            </button>
            <button className="button small" disabled={bulkBusy || shown.length === 0} onClick={() => setBulk('reject')}>
              <ListX size={13} /> Reject all {shown.length}
            </button>
          </span>
        </div>
      )}

      {tab === 'waiting' && (
        <div className="proposal-list">
          {shown.map((p) => (
            <ProposalCard
              key={p.id}
              proposal={p}
              onApprove={(fields) =>
                act(() => call(api.approveProposal(p.id, fields)), `Saved to the world: ${describeFields(p.kind, fields ?? p.fields)}`)
              }
              onReject={() => act(() => call(api.rejectProposal(p.id)), 'Suggestion rejected.')}
            />
          ))}
        </div>
      )}

      {bulk && (
        <Modal
          title={bulk === 'approve' ? `Approve ${shown.length} suggestions?` : `Reject ${shown.length} suggestions?`}
          onClose={() => !bulkBusy && setBulk(null)}
          footer={
            <>
              <button className="button" disabled={bulkBusy} onClick={() => setBulk(null)}>
                Cancel
              </button>
              <button
                className={`button ${bulk === 'approve' ? 'primary' : 'danger'}`}
                autoFocus
                disabled={bulkBusy}
                onClick={() => void runBulk(bulk)}
              >
                {bulkBusy ? 'Working…' : bulk === 'approve' ? `Approve all ${shown.length}` : `Reject all ${shown.length}`}
              </button>
            </>
          }
        >
          <p>
            {bulk === 'approve'
              ? 'Every suggestion shown will be saved to the world as it is, without editing.'
              : 'Every suggestion shown will be turned down and nothing from them joins the world.'}
            {shownLabel ? ` That is only the ones ${shownLabel.charAt(0).toLowerCase()}${shownLabel.slice(1)}.` : ' That is everything waiting.'}
          </p>
          {bulk === 'approve' ? (
            <p className="hint">
              Characters, places and groups are saved first. Anything that can't be saved, like a fact about someone not in
              the world, stays here for you to fix. You can remove saved entries later in World memory.
            </p>
          ) : (
            <p className="hint">They stay listed in the Reviewed tab. The imported file itself is kept, so you can import it again later.</p>
          )}
        </Modal>
      )}

      {tab === 'reviewed' && (
        <div className="reviewed-list">
          {reviewed.length === 0 && <p className="muted">No reviewed suggestions yet.</p>}
          {reviewed.map((p) => (
            <div key={p.id} className="reviewed-item">
              <span className={`pill status-${p.status}`}>{STATUS_LABELS[p.status]}</span>
              <span className={`pill kind kind-${p.kind}`}>{MEMORY_KIND_LABELS[p.kind]}</span>
              <span className="reviewed-title">{describeFields(p.kind, p.fields)}</span>
              {p.edited && <span className="pill subtle">edited</span>}
              <span className="muted small reviewed-when">
                {p.reviewNote ? `${p.reviewNote} · ` : ''}
                {formatRelative(p.reviewedAt)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const STATUS_LABELS: Record<MemoryProposalView['status'], string> = {
  pending: 'Waiting',
  approved: 'Approved',
  rejected: 'Rejected',
  superseded: 'Withdrawn'
}

function ProposalCard({
  proposal: p,
  onApprove,
  onReject
}: {
  proposal: MemoryProposalView
  onApprove: (fields?: MemoryFields) => Promise<void>
  onReject: () => Promise<void>
}) {
  const [editing, setEditing] = useState<MemoryFields | null>(null)
  const [busy, setBusy] = useState(false)
  const specs = MEMORY_FIELDS[p.kind]
  const titleKey = specs[0].key

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  const missingRequired = editing ? specs.some((s) => s.required && !editing[s.key]?.trim()) : false

  return (
    <article className="proposal">
      <div className="proposal-head">
        <span className={`pill kind kind-${p.kind}`}>{MEMORY_KIND_LABELS[p.kind]}</span>
        {p.action === 'create' ? (
          <span className="pill subtle">new</span>
        ) : (
          <span className="pill subtle">
            {p.kind === 'thread' && p.targetName
              ? `${p.fields.status === 'resolved' ? 'resolves' : 'updates'} ${p.targetName}`
              : p.targetName
                ? p.replaces
                  ? `replaces ${p.targetName}'s text`
                  : `adds to ${p.targetName}`
                : 'changes a value'}
          </span>
        )}
        {p.conversationTitle && <span className="muted small proposal-from">from “{p.conversationTitle}”</span>}
        {p.importName && <span className="muted small proposal-from">imported from {p.importName}</span>}
      </div>

      {editing ? (
        <div className="proposal-edit">
          {specs.map((spec) => (
            <label key={spec.key} className="field">
              <span className="field-label">
                {spec.label}
                {spec.required && ' *'}
              </span>
              {spec.multiline ? (
                <textarea
                  className="input textarea"
                  rows={3}
                  value={editing[spec.key] ?? ''}
                  onChange={(e) => setEditing({ ...editing, [spec.key]: e.target.value })}
                />
              ) : (
                <input
                  className="input"
                  value={editing[spec.key] ?? ''}
                  onChange={(e) => setEditing({ ...editing, [spec.key]: e.target.value })}
                />
              )}
              {spec.hint && <span className="hint">{spec.hint}</span>}
            </label>
          ))}
          <p className="hint">The AI's original suggestion is kept in the history alongside your version.</p>
        </div>
      ) : (
        <>
          <h3 className="proposal-title">{describeFields(p.kind, p.fields)}</h3>
          <dl className="proposal-fields">
            {specs
              .filter((s) => s.key !== titleKey && p.fields[s.key] && !(p.kind === 'knowledge' && s.key === 'character'))
              .filter((s) => !(p.kind === 'knowledge' && s.key === 'belief'))
              .filter((s) => !(p.kind === 'relationship' && ['relation', 'to'].includes(s.key)))
              .filter((s) => !(p.kind === 'world_state' && ['key', 'value'].includes(s.key)))
              .filter((s) => !(p.kind === 'thread' && s.key === 'status' && p.fields.status === 'open'))
              .filter((s) => !(p.kind === 'bond' && ['trust', 'affection', 'respect', 'feeling'].includes(s.key)))
              .filter((s) => !(p.kind === 'time' && ['days', 'time_of_day'].includes(s.key)))
              .map((s) => (
                <div key={s.key} className="proposal-field">
                  <dt>{s.label}</dt>
                  <dd>{p.fields[s.key]}</dd>
                </div>
              ))}
          </dl>
        </>
      )}

      {p.sources.map((s, i) => (
        <div key={s.messageId ?? `import-${i}`} className={`proposal-source${s.messageExists ? '' : ' gone'}`}>
          <MessageSquareQuote size={14} />
          <span className="proposal-quote">“{s.excerpt}”</span>
          {!s.verified && <span className="pill subtle">not an exact quote</span>}
        </div>
      ))}

      {p.reasoning && !p.importName && <p className="hint">AI's note: {p.reasoning}</p>}

      {p.warnings.length > 0 && (
        <ul className="proposal-warnings">
          {p.warnings.map((w) => (
            <li key={w}>
              <TriangleAlert size={13} /> {w}
            </li>
          ))}
        </ul>
      )}

      <div className="proposal-actions">
        {editing ? (
          <>
            <button
              className="button small primary"
              disabled={busy || missingRequired}
              onClick={() => run(() => onApprove(editing))}
            >
              <Check size={13} /> Save and approve
            </button>
            <button className="button small" disabled={busy} onClick={() => setEditing(null)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button className="button small primary" disabled={busy} onClick={() => run(() => onApprove())}>
              <Check size={13} /> Approve
            </button>
            <button className="button small" disabled={busy} onClick={() => setEditing({ ...p.fields })}>
              <Pencil size={13} /> Edit
            </button>
            <button className="button small" disabled={busy} onClick={() => run(onReject)}>
              <X size={13} /> Reject
            </button>
          </>
        )}
      </div>
    </article>
  )
}
