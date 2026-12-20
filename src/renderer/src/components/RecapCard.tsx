import { useState } from 'react'
import { ChevronDown, ChevronRight, History, RefreshCw, Square, X } from 'lucide-react'
import { chapterWord, type Chapter } from '@shared/chapters'
import type { RecapView } from '@shared/types'

export { BREAK_HOURS, breakLength } from '@shared/breaks'
import { breakLength } from '@shared/breaks'

export type RecapState = { writing: string } | { recap: RecapView; stale: boolean }

interface StripProps {
  since: string
  hasSaved: boolean
  onRecap: () => void
  onDismiss: () => void
}

/** The thin "Welcome back" strip at the top of a chat that has been quiet for a while. */
export function WelcomeBackStrip({ since, hasSaved, onRecap, onDismiss }: StripProps) {
  return (
    <div className="welcome-strip" role="status">
      <History size={14} />
      <span className="welcome-strip-text">
        <strong>Welcome back.</strong> It's been {breakLength(since)} since this story last moved.
      </span>
      <button className="button small" onClick={onRecap}>
        Previously on…
      </button>
      <button className="icon-button tiny" onClick={onDismiss} title={hasSaved ? 'Close' : 'No thanks'}>
        <X size={13} />
      </button>
    </div>
  )
}

interface CardProps {
  title: string
  /** The chapters of the story on screen; earlier ones are listed under the recap. */
  chapters?: Chapter[]
  state: RecapState
  onAgain: () => void
  onStop: () => void
  onClose: () => void
}

/**
 * The "Previously on…" card: a short recap of where the story stands, over the chat
 * (or the visual novel stage). Only a reminder for you: it is never part of the story.
 */
export function RecapCard({ title, chapters = [], state, onAgain, onStop, onClose }: CardProps) {
  const writing = 'writing' in state
  const [showChapters, setShowChapters] = useState(false)
  // With chapters, the recap is about the newest one; the ones before are listed by their summaries.
  const hasChapters = chapters.length > 1 || chapters.some((c) => c.ended)
  const current = hasChapters ? chapters.at(-1) : undefined
  const earlier = hasChapters ? chapters.filter((c) => c.ended && c !== current) : []
  return (
    <div className="recap-layer" onMouseDown={writing ? undefined : onClose}>
      <div className="recap-card" role="dialog" aria-label="Previously on" onMouseDown={(e) => e.stopPropagation()}>
        <div className="recap-kicker">Previously on</div>
        <h2 className="recap-title">{title}</h2>
        {current && (
          <div className="recap-chapter small">
            {current.ended ? `The end of ${chapterWord(current.number)}` : chapterWord(current.number)}
            {current.title ? ` · ${current.title}` : ''}
          </div>
        )}
        <div className="recap-rule" aria-hidden="true" />
        {writing ? (
          <div className="recap-writing">
            <span className="typing"><i /><i /><i /></span>
            <span className="muted small">The narrator is remembering…</span>
          </div>
        ) : (
          <>
            <p className="recap-text">{state.recap.text}</p>
            {state.stale && <p className="small muted recap-stale">Written before the newest messages. Write it again to include them.</p>}
          </>
        )}
        {earlier.length > 0 && (
          <div className="recap-chapters">
            <button className="recap-chapters-toggle small" onClick={() => setShowChapters((v) => !v)} aria-expanded={showChapters}>
              {showChapters ? <ChevronDown size={13} /> : <ChevronRight size={13} />} The story so far: {earlier.length} earlier chapter{earlier.length === 1 ? '' : 's'}
            </button>
            {showChapters && (
              <ol className="recap-chapter-list">
                {earlier.map((c) => (
                  <li key={c.number}>
                    <span className="recap-chapter-name">
                      {chapterWord(c.number)}
                      {c.title ? `: ${c.title}` : ''}
                    </span>
                    <span className="small muted">{c.summary || 'No summary yet. Add one from the Chapters panel.'}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
        <div className="recap-actions">
          {writing ? (
            <button className="button small" onClick={onStop}>
              <Square size={12} /> Stop
            </button>
          ) : (
            <>
              <button className="button small" onClick={onAgain} title="Ask the AI for a new recap">
                <RefreshCw size={13} /> Write it again
              </button>
              <button className="button primary" onClick={onClose} autoFocus>
                Continue the story
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
