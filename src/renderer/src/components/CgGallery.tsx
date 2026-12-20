import { useCallback, useEffect, useState } from 'react'
import { ArchiveRestore, ChevronLeft, ChevronRight, Images, MessagesSquare, MonitorPlay, Search, Trash2, X } from 'lucide-react'
import type { CgGalleryView, CgView } from '@shared/types'
import { api, call } from '../api'
import { formatDate } from '../format'
import type { Notify } from './Toasts'

/**
 * The universe's CG gallery: every CG you kept, newest first, with what happened.
 * Click one to see it big, change its description, or (from a chat) show it again.
 * Deleting moves a CG to Recently deleted at the bottom, where it can be restored
 * or deleted forever.
 */
export function CgGallery({
  notify,
  onShow,
  shownId,
  onChanged
}: {
  notify: Notify
  /** Only inside a chat: shows a CG over the visual novel stage. */
  onShow?: (cg: CgView) => void
  /** The CG the chat is showing now. */
  shownId?: string | null
  /** Something was deleted or restored (so a chat can drop a CG it no longer may show). */
  onChanged?: () => void
}) {
  const [view, setView] = useState<CgGalleryView | null>(null)
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void call(api.getCgGallery())
      .then(setView)
      .catch((e: Error) => notify(e.message, 'error'))
  }, [notify])

  const run = useCallback(
    async (action: () => Promise<CgGalleryView>, message: string) => {
      setBusy(true)
      try {
        setView(await action())
        notify(message)
        onChanged?.()
      } catch (e) {
        notify((e as Error).message, 'error')
      } finally {
        setBusy(false)
      }
    },
    [notify, onChanged]
  )

  const replace = (cg: CgView) =>
    setView((v) => (v ? { ...v, cgs: v.cgs.map((c) => (c.id === cg.id ? cg : c)) } : v))

  if (!view) return <p className="muted">Loading…</p>

  const q = query.trim().toLowerCase()
  const list = q
    ? view.cgs.filter((c) => [c.description, c.prompt, c.conversationTitle ?? ''].some((t) => t.toLowerCase().includes(q)))
    : view.cgs
  const openIndex = list.findIndex((c) => c.id === openId)
  const open = openIndex >= 0 ? list[openIndex] : null

  return (
    <div className="cg-gallery">
      {view.cgs.length > 0 && (
        <div className="cg-gallery-bar">
          <div className="search">
            <Search size={14} />
            <input className="input" value={query} placeholder="Search what happened…" onChange={(e) => setQuery(e.target.value)} />
          </div>
          <span className="muted small">
            {view.cgs.length === 1 ? '1 CG' : `${view.cgs.length} CGs`}
          </span>
        </div>
      )}

      {view.cgs.length === 0 ? (
        <div className="cg-gallery-empty">
          <Images size={30} />
          <p>No CGs yet.</p>
          <p className="muted small">
            In a chat, switch to visual novel mode and press the CG button in the text box. Every CG you keep is saved here
            with what happened, so you can look back at your story.
          </p>
        </div>
      ) : list.length === 0 ? (
        <p className="muted small">No CG matches “{query}”.</p>
      ) : (
        <div className="cg-grid">
          {list.map((cg) => (
            <button key={cg.id} className={`cg-tile${cg.id === shownId ? ' shown' : ''}`} onClick={() => setOpenId(cg.id)} title="Click to view">
              <div className="cg-thumb">
                <img src={cg.url} alt="" loading="lazy" draggable={false} />
                {cg.id === shownId && <span className="cg-shown-badge">On screen</span>}
              </div>
              <span className="cg-tile-text">{cg.description || <i className="muted">No description</i>}</span>
              <span className="cg-tile-meta small muted">
                {formatDate(cg.createdAt)}
                {cg.conversationTitle ? ` · ${cg.conversationTitle}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}

      {view.deleted.length > 0 && (
        <details className="cg-deleted">
          <summary className="small muted">Recently deleted ({view.deleted.length})</summary>
          <div className="cg-grid small-grid">
            {view.deleted.map((cg) => (
              <figure key={cg.id} className="cg-tile deleted">
                <div className="cg-thumb">
                  <img src={cg.url} alt="" loading="lazy" draggable={false} />
                </div>
                <span className="cg-tile-text small">{cg.description || <i className="muted">No description</i>}</span>
                <div className="row cg-deleted-actions">
                  <button className="button small" disabled={busy} onClick={() => run(() => call(api.restoreCg(cg.id)), 'CG restored.')}>
                    <ArchiveRestore size={13} /> Restore
                  </button>
                  <button
                    className="button small danger"
                    disabled={busy}
                    onClick={() => run(() => call(api.purgeCg(cg.id)), 'CG deleted forever.')}
                    title="Removes the picture file. This can't be undone."
                  >
                    <Trash2 size={13} /> Delete forever
                  </button>
                </div>
              </figure>
            ))}
          </div>
        </details>
      )}

      {open && (
        <CgViewer
          key={open.id}
          cg={open}
          busy={busy}
          isShown={open.id === shownId}
          onClose={() => setOpenId(null)}
          onPrev={openIndex > 0 ? () => setOpenId(list[openIndex - 1].id) : undefined}
          onNext={openIndex < list.length - 1 ? () => setOpenId(list[openIndex + 1].id) : undefined}
          onShow={onShow ? () => onShow(open) : undefined}
          onDescription={async (text) => {
            try {
              replace(await call(api.setCgDescription(open.id, text)))
            } catch (e) {
              notify((e as Error).message, 'error')
            }
          }}
          onDelete={() => {
            setOpenId(null)
            void run(() => call(api.deleteCg(open.id)), 'Moved to Recently deleted.')
          }}
        />
      )}
    </div>
  )
}

/** One CG, big, with what happened under it. ← and → step through the gallery. */
function CgViewer({
  cg,
  busy,
  isShown,
  onClose,
  onPrev,
  onNext,
  onShow,
  onDescription,
  onDelete
}: {
  cg: CgView
  busy: boolean
  isShown: boolean
  onClose: () => void
  onPrev?: () => void
  onNext?: () => void
  onShow?: () => void
  onDescription: (text: string) => Promise<void>
  onDelete: () => void
}) {
  const [text, setText] = useState(cg.description)
  useEffect(() => setText(cg.description), [cg.description])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest('input, textarea')) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      } else if (e.key === 'ArrowLeft' && onPrev) onPrev()
      else if (e.key === 'ArrowRight' && onNext) onNext()
    }
    // Capture, so the visual novel's own keys don't also turn its pages.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, onPrev, onNext])

  return (
    <div className="lightbox cg-viewer" onMouseDown={onClose}>
      <div className="cg-viewer-picture" onMouseDown={(e) => e.stopPropagation()}>
        {onPrev && (
          <button className="icon-button cg-viewer-arrow prev" onClick={onPrev} aria-label="Previous CG">
            <ChevronLeft size={26} />
          </button>
        )}
        <img src={cg.url} alt={cg.description} draggable={false} />
        {onNext && (
          <button className="icon-button cg-viewer-arrow next" onClick={onNext} aria-label="Next CG">
            <ChevronRight size={26} />
          </button>
        )}
      </div>
      <div className="cg-viewer-bar" onMouseDown={(e) => e.stopPropagation()}>
        <textarea
          className="input cg-viewer-text"
          rows={2}
          value={text}
          maxLength={1000}
          placeholder="What happened…"
          aria-label="What happened"
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => text.trim() !== cg.description && void onDescription(text)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              e.currentTarget.blur()
            }
            if (e.key === 'Escape') {
              e.stopPropagation()
              setText(cg.description)
              e.currentTarget.blur()
            }
          }}
        />
        <div className="cg-viewer-actions">
          <span className="small muted cg-viewer-meta">
            {formatDate(cg.createdAt)}
            {cg.conversationTitle && (
              <>
                {' · '}
                <MessagesSquare size={12} /> {cg.conversationTitle}
              </>
            )}
          </span>
          <span className="spacer" />
          {onShow && (
            <button className="button small" disabled={busy || isShown} onClick={onShow} title="Show this CG over the scene">
              <MonitorPlay size={13} /> {isShown ? 'On screen' : 'Show in this chat'}
            </button>
          )}
          <button className="button small danger" disabled={busy} onClick={onDelete} title="Move to Recently deleted">
            <Trash2 size={13} /> Delete
          </button>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
      </div>
    </div>
  )
}
