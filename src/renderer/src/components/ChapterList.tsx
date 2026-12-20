import { useState } from 'react'
import { BookDown, BookOpenCheck, Pencil, Combine } from 'lucide-react'
import type { ChapterBreakView, MessageView } from '@shared/types'
import { chapterWord, chaptersOf, type Chapter } from '@shared/chapters'

interface Props {
  messages: MessageView[]
  breaks: ChapterBreakView[]
  busy: boolean
  /** Go to a message. `onScreen` = false when it is on another version of the story. */
  onJump: (messageId: string, onScreen: boolean) => void
  /** End the chapter at the newest message. */
  onEndHere: () => void
  onEdit: (chapter: Chapter, brk: ChapterBreakView) => void
  onJoin: (brk: ChapterBreakView) => void
  onExport: (chapterNumber: number) => void
}

export { chapterWord }

/**
 * The chapter list (in the search and bookmarks panel): every chapter of the story on
 * screen, like a book's contents. Click one to go to its first message.
 */
export function ChapterList({ messages, breaks, busy, onJump, onEndHere, onEdit, onJoin, onExport }: Props) {
  const [joining, setJoining] = useState<string | null>(null)
  const { chapters, nextNumber } = chaptersOf(messages, breaks.filter((b) => b.onScreen))
  const byId = new Map(breaks.map((b) => [b.id, b]))
  const elsewhere = breaks.filter((b) => !b.onScreen)
  const last = messages.at(-1)
  const lastEnds = !!last && breaks.some((b) => b.messageId === last.id)
  const current = chapters.find((c) => !c.ended)

  return (
    <div className="finder-list chapter-list">
      <div className="chapter-end-row">
        {lastEnds ? (
          <p className="small muted chapter-next-note">
            <BookOpenCheck size={13} /> {chapterWord(nextNumber)} begins with your next message. The narrator will open it like a new chapter.
          </p>
        ) : (
          <button className="button small primary" onClick={onEndHere} disabled={busy || !last} title="Mark the newest message as the end of this chapter, and give it a title">
            <BookOpenCheck size={14} /> End {chapterWord(current?.number ?? nextNumber)} here…
          </button>
        )}
      </div>
      {chapters.length === 0 && <p className="finder-empty muted small">No story yet. Chapters start once the story does.</p>}
      {chapters.map((c) => {
        const brk = c.breakId ? byId.get(c.breakId) ?? null : null
        return (
          <div key={c.breakId ?? 'open'} className={`chapter-item${c.ended ? '' : ' open'}`}>
            <button className="finder-item" onClick={() => onJump(c.firstMessageId, true)} title="Go to the start of this chapter">
              <span className="chapter-kicker">{chapterWord(c.number)}</span>
              <span className="chapter-title">
                {c.title || (c.ended ? <span className="muted">Untitled</span> : <span className="muted">In progress</span>)}
              </span>
              {c.summary && <span className="finder-item-text small">{c.summary}</span>}
              <span className="small muted">
                {c.messageCount} message{c.messageCount === 1 ? '' : 's'}
                {c.ended && !c.summary ? ' · no summary yet' : ''}
              </span>
            </button>
            <span className="finder-bookmark-actions">
              {brk && (
                <button className="icon-button tiny" onClick={() => onEdit(c, brk)} title="Title and summary (the AI can suggest them)">
                  <Pencil size={13} />
                </button>
              )}
              <button className="icon-button tiny" onClick={() => onExport(c.number)} title="Export only this chapter">
                <BookDown size={13} />
              </button>
              {brk && (
                <button
                  className={`icon-button tiny danger-hover${joining === brk.id ? ' active' : ''}`}
                  onClick={() => {
                    if (joining === brk.id) {
                      setJoining(null)
                      onJoin(brk)
                    } else setJoining(brk.id)
                  }}
                  onMouseLeave={() => setJoining((j) => (j === brk.id ? null : j))}
                  title={joining === brk.id ? 'Click again to join this chapter with the next one' : 'Remove this chapter break (joins it with the next chapter; no messages are deleted)'}
                >
                  <Combine size={13} />
                </button>
              )}
            </span>
          </div>
        )
      })}
      {elsewhere.length > 0 && (
        <>
          <p className="finder-count muted small">On other versions of the story</p>
          {elsewhere.map((b) => (
            <button key={b.id} className="finder-item" onClick={() => onJump(b.messageId, false)} title="Switch to the version of the story with this chapter end">
              <span className="finder-item-meta small">
                <b>{b.title || 'Untitled chapter'}</b>
                <span className="pill subtle">other version</span>
              </span>
            </button>
          ))}
        </>
      )}
    </div>
  )
}
