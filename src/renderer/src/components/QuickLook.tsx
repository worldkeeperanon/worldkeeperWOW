import { createContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { NotebookPen, X } from 'lucide-react'
import type { CharacterQuickLook } from '@shared/types'
import { BOND_SCALES, describeScore } from '@shared/bonds'
import { api, call } from '../api'
import { monogramHue } from '../format'

/**
 * Character quick-look: click a character's name in the story to see who they are,
 * without leaving the chat. The chat provides this; names become buttons when it is set.
 */
export const QuickLookContext = createContext<((speaker: string, anchor: DOMRect) => void) | null>(null)

export interface QuickLookTarget {
  speaker: string
  anchor: DOMRect
}

interface Props {
  conversationId: string
  target: QuickLookTarget
  onClose: () => void
  /** Opens this character's diary in the chat (not offered for your own personas). */
  onOpenDiary?: (characterId: string) => void
}

/** The little card that opens next to the name you clicked. */
export function QuickLookCard({ conversationId, target, onClose, onOpenDiary }: Props) {
  const [info, setInfo] = useState<CharacterQuickLook | null | 'loading'>('loading')
  const [zoom, setZoom] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' })

  useEffect(() => {
    setInfo('loading')
    void call(api.characterQuickLook(conversationId, target.speaker))
      .then(setInfo)
      .catch(() => setInfo(null))
  }, [conversationId, target.speaker])

  // Next to the name, but always fully on screen.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const a = target.anchor
    const left = Math.max(8, Math.min(a.left, window.innerWidth - width - 8))
    const below = a.bottom + 6
    const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, a.top - height - 6)
    setPos({ left, top })
  }, [info, target.anchor])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (zoom) setZoom(false)
        else onClose()
      }
    }
    const onDown = (e: MouseEvent) => {
      if (!zoom && ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mousedown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mousedown', onDown, true)
    }
  }, [onClose, zoom])

  const hue = monogramHue(target.speaker.toLowerCase())
  return (
    <>
      <div ref={ref} className="quicklook" style={{ ...pos, '--hue': hue } as CSSProperties} role="dialog" aria-label={target.speaker}>
        <button className="icon-button tiny quicklook-close" onClick={onClose} aria-label="Close">
          <X size={13} />
        </button>
        {info === 'loading' ? (
          <div className="quicklook-loading">
            <span className="typing"><i /><i /><i /></span>
          </div>
        ) : !info ? (
          <div className="quicklook-unknown">
            <div className="quicklook-name">{target.speaker}</div>
            <p className="small muted">
              Not in World memory yet. Press <strong>Find memories</strong> to let the AI suggest them, or add them on the
              Characters page.
            </p>
          </div>
        ) : (
          <div className="quicklook-body">
            {info.portraitUrl ? (
              <button className="quicklook-portrait" onClick={() => setZoom(true)} title="Click to enlarge">
                <img src={info.portraitUrl} alt={info.name} draggable={false} />
              </button>
            ) : (
              <div className="quicklook-portrait monogram-big" aria-hidden="true">
                {info.name.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="quicklook-info">
              <div className="quicklook-name">
                {info.name}
                {info.isPersona && <span className="quicklook-tag">You</span>}
              </div>
              {info.aliases.length > 0 && <div className="quicklook-aliases small muted">Also: {info.aliases.join(', ')}</div>}
              <p className="quicklook-summary">{info.summary || <span className="muted">No description yet.</span>}</p>
              {info.bond && (
                <div className="quicklook-bond">
                  {BOND_SCALES.map((s) => {
                    const v = info.bond![s.key]
                    return (
                      <div key={s.key} className="quicklook-bar" title={`${s.label} ${v > 0 ? '+' : ''}${v}: ${describeScore(s.key, v)}`}>
                        <span className="quicklook-bar-label">{s.label}</span>
                        <span className="quicklook-bar-track">
                          <span
                            className={`quicklook-bar-fill${v < 0 ? ' negative' : ''}`}
                            style={{ left: v < 0 ? `${50 + v * 5}%` : '50%', width: `${Math.abs(v) * 5}%` }}
                          />
                        </span>
                        <span className="quicklook-bar-value">{v > 0 ? `+${v}` : v}</span>
                      </div>
                    )
                  })}
                  {info.bond.feeling && <div className="quicklook-feeling small">“{info.bond.feeling}”</div>}
                </div>
              )}
              {onOpenDiary && !info.isPersona && (
                <button className="button small quicklook-diary" onClick={() => onOpenDiary(info.characterId)} title={`Read ${info.name}'s private diary about this story`}>
                  <NotebookPen size={13} /> Read their diary
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {zoom && info && info !== 'loading' && info.portraitUrl && (
        <div className="lightbox" onMouseDown={() => setZoom(false)}>
          <img src={info.portraitUrl} alt={info.name} />
        </div>
      )}
    </>
  )
}
