import { useCallback, useEffect, useState } from 'react'
import { EyeOff, Megaphone, Pin, Plus, Sparkle } from 'lucide-react'
import { DEFAULT_AFTER, MAX_AFTER, MIN_AFTER, type SpotlightChoices, type SpotlightEntry, type SpotlightView } from '@shared/spotlight'
import { api, call } from '../api'
import { Modal } from './Modal'
import { Portrait } from './Portrait'
import type { CharacterPortrait } from '@shared/types'

/**
 * The character spotlight for one chat: who has been away from the story the longest,
 * and the short note the narrator gets so nobody (OCs especially) is forgotten.
 */
export function SpotlightDialog({
  conversationId,
  portraits,
  onClose,
  onError,
  onChanged
}: {
  conversationId: string
  /** Faces for the list. */
  portraits: CharacterPortrait[]
  onClose: () => void
  onError: (message: string) => void
  onChanged?: (view: SpotlightView) => void
}) {
  const [view, setView] = useState<SpotlightView | null>(null)
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState('')
  const [after, setAfter] = useState(String(DEFAULT_AFTER))

  const take = useCallback(
    (v: SpotlightView) => {
      setView(v)
      setAfter(String(v.after))
      onChanged?.(v)
    },
    [onChanged]
  )
  useEffect(() => {
    void call(api.getSpotlight(conversationId))
      .then(take)
      .catch((e: Error) => onError(e.message))
  }, [conversationId, onError, take])

  const save = async (choices: SpotlightChoices) => {
    setBusy(true)
    try {
      take(await call(api.setSpotlight(conversationId, choices)))
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const toggle = (list: 'keep' | 'skip' | 'soon', id: string, on: boolean) => {
    if (!view) return
    const c = view.choices
    const next: SpotlightChoices = { ...c, [list]: on ? [...(c[list] ?? []), id] : (c[list] ?? []).filter((x) => x !== id) }
    // Leaving someone out cancels "bring back" and "keep", and the other way round.
    if (on && list === 'skip') {
      next.keep = (c.keep ?? []).filter((x) => x !== id)
      next.soon = (c.soon ?? []).filter((x) => x !== id)
    }
    if (on && list !== 'skip') next.skip = (c.skip ?? []).filter((x) => x !== id)
    void save(next)
  }
  const saveAfter = () => {
    if (!view) return
    const n = Math.round(Number(after))
    if (!Number.isFinite(n) || n === view.after) return setAfter(String(view.after))
    void save({ ...view.choices, after: Math.min(MAX_AFTER, Math.max(MIN_AFTER, n)) })
  }

  const off = !!view?.choices.off
  const entries = view?.entries ?? []
  const away = entries.filter((e) => !e.skipped)
  const skipped = entries.filter((e) => e.skipped)
  const portraitOf = (id: string) => portraits.find((p) => p.characterId === id)?.portraitUrl ?? null

  return (
    <Modal
      title="Spotlight"
      wide
      onClose={onClose}
      footer={
        <>
          {view && view.others.length > 0 && !off && (
            <div className="bond-add">
              <select className="input" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Character to keep in the story">
                <option value="">Keep someone else in the story…</option>
                {view.others.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                className="button small"
                disabled={!adding || busy}
                onClick={() => {
                  toggle('keep', adding, true)
                  setAdding('')
                }}
              >
                <Plus size={13} /> Add
              </button>
            </div>
          )}
          <span className="spacer" />
          <button className="button" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className="spotlight-dialog">
        <p className="muted small">
          In a long story the narrator tends to stick with the same few people. The spotlight watches your OCs, everyone who has
          already been part of this story, and anyone you keep here. When someone has been away too long, the narrator gets one
          short line asking to bring them back when it fits. At most two names at a time, so it takes almost no room from your
          memories.
        </p>
        <div className="spotlight-settings">
          <label className="checkbox">
            <input type="checkbox" checked={!off} disabled={!view || busy} onChange={(e) => view && void save({ ...view.choices, off: !e.target.checked })} />
            Spotlight on in this chat
          </label>
          <label className="spotlight-after">
            Suggest someone after
            <input
              className="input"
              type="number"
              min={MIN_AFTER}
              max={MAX_AFTER}
              value={after}
              disabled={!view || busy || off}
              onChange={(e) => setAfter(e.target.value)}
              onBlur={saveAfter}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              aria-label="Messages away before someone is suggested"
            />
            messages away
          </label>
        </div>

        {view && !off && (
          <div className={`spotlight-note${view.note ? '' : ' empty'}`}>
            <span className="field-label">
              <Megaphone size={13} /> Next reply
            </span>
            {view.note ? <p className="small">{view.note}</p> : <p className="small muted">Nobody has been away long enough. The narrator gets no spotlight note.</p>}
          </div>
        )}

        {view && !off && away.length === 0 && (
          <div className="bond-empty">
            <Sparkle size={22} />
            <p>Nobody to watch yet</p>
            <p className="small">Characters appear here once they've been in this story, or when they're tagged as an OC.</p>
          </div>
        )}
        {!off &&
          away.map((e) => (
            <SpotlightRow
              key={e.id}
              entry={e}
              picked={view!.picks.includes(e.id)}
              after={view!.after}
              portraitUrl={portraitOf(e.id)}
              busy={busy}
              onToggle={toggle}
            />
          ))}
        {!off && skipped.length > 0 && (
          <>
            <span className="field-label">Left out</span>
            {skipped.map((e) => (
              <SpotlightRow key={e.id} entry={e} picked={false} after={view!.after} portraitUrl={portraitOf(e.id)} busy={busy} onToggle={toggle} />
            ))}
          </>
        )}
      </div>
    </Modal>
  )
}

function SpotlightRow({
  entry: e,
  picked,
  after,
  portraitUrl,
  busy,
  onToggle
}: {
  entry: SpotlightEntry
  picked: boolean
  after: number
  portraitUrl: string | null
  busy: boolean
  onToggle: (list: 'keep' | 'skip' | 'soon', id: string, on: boolean) => void
}) {
  const seen = e.lastSeen === null ? 'Not in this story yet' : e.lastSeen === 0 ? 'In the newest message' : `Last seen ${e.lastSeen} message${e.lastSeen === 1 ? '' : 's'} ago`
  const why = e.kept ? 'kept in the story' : e.appearances > 0 ? `in ${e.appearances} message${e.appearances === 1 ? '' : 's'}` : ''
  const fill = e.lastSeen === null ? 100 : Math.min(100, Math.round((e.lastSeen / after) * 100))
  return (
    <div className={`spotlight-row${picked ? ' picked' : ''}${e.skipped ? ' skipped' : ''}`}>
      <Portrait url={portraitUrl} name={e.name} seed={e.id} className="bond-portrait" />
      <div className="spotlight-name">
        <span>
          <b>{e.name}</b> {e.isOriginal && <span className="pill oc-pill">OC</span>}{' '}
          {picked && <span className="pill spotlight-pill">{e.soon ? 'asked for' : 'in the next note'}</span>}
        </span>
        <span className="small muted">
          {seen}
          {why ? ` · ${why}` : ''}
        </span>
        {!e.skipped && (
          <span className="spotlight-away" title={`${fill}% of the way to being suggested`}>
            <span className={`spotlight-away-fill${e.due ? ' due' : ''}`} style={{ width: `${fill}%` }} />
          </span>
        )}
      </div>
      <div className="spotlight-actions">
        {!e.skipped && (
          <button
            className={`button small${e.soon ? ' active' : ''}`}
            disabled={busy}
            onClick={() => onToggle('soon', e.id, !e.soon)}
            title={e.soon ? 'Stop asking for them' : 'Ask the narrator to bring them in with the next reply'}
          >
            <Megaphone size={13} /> {e.soon ? 'Asked' : 'Bring back'}
          </button>
        )}
        {!e.skipped && !e.isOriginal && (
          <button
            className={`icon-button${e.kept ? ' active' : ''}`}
            disabled={busy}
            onClick={() => onToggle('keep', e.id, !e.kept)}
            title={e.kept ? 'Stop keeping them in the story' : 'Keep them in the story: always watch them'}
            aria-pressed={e.kept}
          >
            <Pin size={14} />
          </button>
        )}
        <button
          className={`icon-button${e.skipped ? ' active' : ''}`}
          disabled={busy}
          onClick={() => onToggle('skip', e.id, !e.skipped)}
          title={e.skipped ? 'Watch them again' : 'Leave them out: never suggest them in this chat'}
          aria-pressed={e.skipped}
        >
          <EyeOff size={14} />
        </button>
      </div>
    </div>
  )
}
