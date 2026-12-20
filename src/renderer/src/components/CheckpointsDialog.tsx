import { useCallback, useEffect, useState } from 'react'
import { Bookmark, Check, Eye, EyeOff, Flag, GitBranch, History, Pencil, RotateCcw, Sparkles, Undo2, X } from 'lucide-react'
import type { ChatCheckpointsView, CheckpointView, RewindChange, RewindPreview, RouteView } from '@shared/types'
import { api, call } from '../api'
import { Modal } from './Modal'

/** What the window is asking you to confirm, if anything. */
type Pending =
  | { action: 'rewind'; checkpoint: CheckpointView; preview: RewindPreview }
  | { action: 'route'; checkpoint: CheckpointView; preview: RewindPreview; name: string }
  | { action: 'switch'; route: RouteView; preview: RewindPreview }

/**
 * Story checkpoints for one chat. A checkpoint saves the world as it is (memories,
 * timeline, story threads, this chat's bonds) at the message on screen. Rewinding puts
 * the chat AND the world back; a route is a "what if" path with its own world.
 */
export function CheckpointsDialog({
  conversationId,
  busy,
  onClose,
  onRewound,
  onError
}: {
  conversationId: string
  /** A reply is being written: saving and rewinding wait until it is done. */
  busy: boolean
  onClose: () => void
  /** Called after the chat and world were changed, with a sentence for a toast. */
  onRewound: (message: string) => void
  onError: (message: string) => void
}) {
  const [view, setView] = useState<ChatCheckpointsView | null>(null)
  const [label, setLabel] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const [working, setWorking] = useState(false)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)

  const load = useCallback(() => {
    void call(api.getCheckpoints(conversationId, showHidden))
      .then(setView)
      .catch((e: Error) => onError(e.message))
  }, [conversationId, showHidden, onError])
  useEffect(load, [load])

  const attempt = async (fn: () => Promise<void>) => {
    setWorking(true)
    try {
      await fn()
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setWorking(false)
    }
  }

  const save = () =>
    attempt(async () => {
      await call(api.saveCheckpoint(conversationId, label))
      setLabel('')
      load()
    })

  const ask = (make: (preview: RewindPreview) => Pending, previewFor: () => Promise<RewindPreview>) =>
    attempt(async () => setPending(make(await previewFor())))

  const confirm = () =>
    attempt(async () => {
      if (!pending) return
      let changed = 0
      let done = ''
      if (pending.action === 'rewind') {
        changed = (await call(api.rewindToCheckpoint(pending.checkpoint.id))).changed
        done = `Rewound to "${pending.checkpoint.label}".`
      } else if (pending.action === 'route') {
        changed = (await call(api.startRoute(pending.checkpoint.id, pending.name))).changed
        done = `Started the route "${pending.name.trim()}".`
      } else {
        changed = (await call(api.switchRoute(pending.route.id))).changed
        done = `Switched to "${pending.route.name}".`
      }
      setPending(null)
      onRewound(
        `${done} ${changed === 0 ? 'The world was already the same.' : changed === 1 ? '1 thing in the world changed back.' : `${changed} things in the world changed back.`} You can undo it from Checkpoints.`
      )
      onClose()
    })

  const current = view?.routes.find((r) => r.current)

  if (pending) {
    const title =
      pending.action === 'rewind'
        ? `Rewind to "${pending.checkpoint.label}"?`
        : pending.action === 'route'
          ? `New route from "${pending.checkpoint.label}"`
          : `Switch to "${pending.route.name}"?`
    const button = pending.action === 'rewind' ? 'Rewind' : pending.action === 'route' ? 'Start route' : 'Switch route'
    return (
      <Modal
        title={title}
        wide
        onClose={() => setPending(null)}
        footer={
          <>
            <button className="button" onClick={() => setPending(null)} disabled={working}>
              Cancel
            </button>
            <button
              className="button primary"
              onClick={() => void confirm()}
              disabled={working || busy || (pending.action === 'route' && !pending.name.trim())}
            >
              {pending.action === 'rewind' ? <RotateCcw size={14} /> : <GitBranch size={14} />} {button}
            </button>
          </>
        }
      >
        <div className="checkpoints-confirm">
          {pending.action === 'route' && (
            <label className="field">
              <span className="field-label">Name of the new route</span>
              <input
                className="input"
                autoFocus
                maxLength={80}
                value={pending.name}
                placeholder="e.g. Sided with the curse"
                onChange={(e) => setPending({ ...pending, name: e.target.value })}
              />
            </label>
          )}
          <p className="checkpoint-goes-to">
            <span className="muted small">The chat goes back to</span>
            <q>{pending.preview.chatGoesTo || 'the start'}</q>
          </p>
          <ChangeList changes={pending.preview.changes} />
          {pending.preview.missing > 0 && (
            <p className="muted small">
              {pending.preview.missing} {pending.preview.missing === 1 ? 'memory was' : 'memories were'} deleted forever since then
              and can't come back.
            </p>
          )}
          <p className="checkpoint-safe small">
            <Undo2 size={14} />
            {pending.action === 'rewind'
              ? 'Where you are now is saved first as a "Before rewinding" checkpoint, so you can undo this.'
              : `Where you are now is kept on "${current?.name ?? 'this route'}", so you can switch back any time.`}{' '}
            Nothing is deleted: memories made later move to the Removed tab.
          </p>
          {busy && <p className="bond-pending small">Wait for the reply to finish first.</p>}
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      title="Checkpoints"
      wide
      onClose={onClose}
      footer={
        <>
          {view && view.hiddenCount > 0 && (
            <button className="button small checkpoint-show-removed" onClick={() => setShowHidden((s) => !s)}>
              {showHidden ? <EyeOff size={14} /> : <Eye size={14} />} {showHidden ? 'Hide removed' : `Show removed (${view.hiddenCount})`}
            </button>
          )}
          <button className="button" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {!view ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="checkpoints-dialog">
          <p className="muted small">
            A checkpoint saves the whole world as it is right now: memories, the timeline, story threads and this chat's bonds.
            Going back to one rewinds the chat <em>and</em> the world. A route is a "what if" path with a world of its own.
          </p>
          <div className="checkpoint-save">
            <input
              className="input"
              value={label}
              maxLength={120}
              placeholder="Name this moment (optional), e.g. Before the festival"
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !working && !busy && void save()}
              aria-label="Checkpoint name"
            />
            <button className="button primary" onClick={() => void save()} disabled={working || busy}>
              <Flag size={14} /> Save checkpoint
            </button>
          </div>
          {busy && <p className="bond-pending small">A reply is being written. Save or rewind once it's done.</p>}

          {view.routes.map((route) => (
            <section key={route.id || 'loose'} className={`checkpoint-route${route.current ? ' current' : ''}`}>
              <header className="checkpoint-route-head">
                <GitBranch size={16} className="muted" />
                {renaming?.id === route.id ? (
                  <span className="checkpoint-rename">
                    <input
                      className="input"
                      autoFocus
                      maxLength={80}
                      value={renaming.name}
                      onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation()
                          setRenaming(null)
                        }
                        if (e.key === 'Enter')
                          void attempt(async () => {
                            await call(api.renameRoute(route.id, renaming.name))
                            setRenaming(null)
                            load()
                          })
                      }}
                      aria-label="Route name"
                    />
                    <button
                      className="icon-button tiny"
                      title="Save name"
                      onClick={() =>
                        void attempt(async () => {
                          await call(api.renameRoute(route.id, renaming.name))
                          setRenaming(null)
                          load()
                        })
                      }
                    >
                      <Check size={13} />
                    </button>
                    <button className="icon-button tiny" title="Cancel" onClick={() => setRenaming(null)}>
                      <X size={13} />
                    </button>
                  </span>
                ) : (
                  <strong className="checkpoint-route-name">{route.name}</strong>
                )}
                {route.current && <span className="checkpoint-here">You are here</span>}
                {route.startedFrom && <span className="muted small">from "{route.startedFrom}"</span>}
                <span className="checkpoint-route-actions">
                  {route.id && renaming?.id !== route.id && (
                    <button className="icon-button tiny" title="Rename route" onClick={() => setRenaming({ id: route.id, name: route.name })}>
                      <Pencil size={13} />
                    </button>
                  )}
                  {route.id && !route.current && (
                    <button
                      className="button small"
                      disabled={working || busy}
                      onClick={() => void ask((preview) => ({ action: 'switch', route, preview }), () => call(api.previewRouteSwitch(route.id)))}
                      title="Go to this route, exactly as you left it"
                    >
                      <History size={14} /> Switch to this route
                    </button>
                  )}
                </span>
              </header>
              {route.checkpoints.length === 0 ? (
                <p className="muted small checkpoint-none">No checkpoints on this route yet.</p>
              ) : (
                <ul className="checkpoint-list">
                  {route.checkpoints.map((cp) => (
                    <li key={cp.id} className={`checkpoint-item kind-${cp.kind}${cp.hidden ? ' hidden' : ''}`}>
                      <span className="checkpoint-icon" title={KIND_TITLE[cp.kind]}>
                        {KIND_ICON[cp.kind]}
                      </span>
                      <div className="checkpoint-body">
                        <div className="checkpoint-title">
                          <strong>{cp.label}</strong>
                          <span className="muted small">{formatWhen(cp.createdAt)}</span>
                        </div>
                        {cp.messageExcerpt && (
                          <p className="checkpoint-excerpt small">
                            <span className="checkpoint-speaker">{cp.messageSpeaker}:</span> {cp.messageExcerpt}
                          </p>
                        )}
                        <p className="muted small checkpoint-counts">{countsLine(cp)}</p>
                      </div>
                      <div className="checkpoint-actions">
                        {cp.hidden ? (
                          <button
                            className="button small"
                            onClick={() =>
                              void attempt(async () => {
                                await call(api.setCheckpointHidden(cp.id, false))
                                load()
                              })
                            }
                          >
                            Restore
                          </button>
                        ) : (
                          <>
                            {route.current && (
                              <button
                                className="button small"
                                disabled={working || busy}
                                onClick={() =>
                                  void ask((preview) => ({ action: 'rewind', checkpoint: cp, preview }), () => call(api.previewRewind(cp.id)))
                                }
                                title="Put the chat and the world back to this moment"
                              >
                                <RotateCcw size={14} /> Rewind here
                              </button>
                            )}
                            <button
                              className="button small"
                              disabled={working || busy}
                              onClick={() =>
                                void ask(
                                  (preview) => ({ action: 'route', checkpoint: cp, preview, name: '' }),
                                  () => call(api.previewRewind(cp.id))
                                )
                              }
                              title="Start a separate what-if path from this moment"
                            >
                              <GitBranch size={14} /> New route from here
                            </button>
                            <button
                              className="icon-button tiny"
                              title="Remove from the list (it can be restored)"
                              onClick={() =>
                                void attempt(async () => {
                                  await call(api.setCheckpointHidden(cp.id, true))
                                  load()
                                })
                              }
                            >
                              <X size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}
    </Modal>
  )
}

/** The changes a rewind would make, grouped. */
function ChangeList({ changes }: { changes: RewindChange[] }) {
  if (changes.length === 0)
    return <p className="checkpoint-nochange small">The world is already the same as at this checkpoint. Only the chat moves.</p>
  const groups: Array<{ action: RewindChange['action']; title: string }> = [
    { action: 'remove', title: 'Taken out (moved to Removed)' },
    { action: 'revert', title: 'Back to how it was' },
    { action: 'restore', title: 'Brought back' }
  ]
  return (
    <div className="checkpoint-changes">
      {groups.map((g) => {
        const items = changes.filter((c) => c.action === g.action)
        if (!items.length) return null
        return (
          <div key={g.action} className={`checkpoint-change-group ${g.action}`}>
            <h4>
              {g.title} <span className="muted small">({items.length})</span>
            </h4>
            <ul>
              {items.slice(0, 40).map((c, i) => (
                <li key={i}>
                  <span className="checkpoint-kind">{c.kind}</span> {c.name}
                </li>
              ))}
              {items.length > 40 && <li className="muted">…and {items.length - 40} more</li>}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

const KIND_ICON = {
  manual: <Flag size={15} />,
  start: <Sparkles size={15} />,
  'before-rewind': <Undo2 size={15} />,
  'route-tip': <Bookmark size={15} />
} as const

const KIND_TITLE = {
  manual: 'Saved by you',
  start: 'Saved when the story began',
  'before-rewind': 'Saved automatically before a rewind',
  'route-tip': 'Saved automatically when you left this route'
} as const

function countsLine(cp: CheckpointView): string {
  const c = cp.counts
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`
  // Messages and memories always; the rest only when there are some.
  return [
    n(c.messages, 'message', 'messages'),
    n(c.memories, 'memory', 'memories'),
    c.events ? n(c.events, 'event', 'events') : '',
    c.openThreads ? n(c.openThreads, 'open thread', 'open threads') : '',
    c.bonds ? n(c.bonds, 'bond', 'bonds') : ''
  ]
    .filter(Boolean)
    .join(' · ')
}

function formatWhen(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
