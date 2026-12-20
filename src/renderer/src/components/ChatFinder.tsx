import { useEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Check, LibraryBig, Pencil, Search, Trash2, X } from 'lucide-react'
import type { BookmarkView, MessageView } from '@shared/types'
import type { ReactNode } from 'react'
import { MAX_RESULTS, searchMessages } from '@shared/chatSearch'

export type FinderTab = 'search' | 'bookmarks' | 'chapters'

interface ChatFinderProps {
  tab: FinderTab
  onTab: (tab: FinderTab) => void
  /** The messages on screen (the branch you are reading). */
  messages: MessageView[]
  userName: string
  bookmarks: BookmarkView[]
  /** Go to a message. `onScreen` = false when it is on another version of the story. */
  onJump: (messageId: string, onScreen: boolean) => void
  onRename: (bookmark: BookmarkView, label: string) => void
  onRemove: (bookmark: BookmarkView) => void
  /** The chapters tab (see ChapterList), and how many chapters the story has. */
  chapters: ReactNode
  chapterCount: number
  onClose: () => void
}

/**
 * Search and bookmarks for one chat, in a panel over the top right of the chat.
 * Search looks through the messages on screen; bookmarks are the moments you saved.
 */
export function ChatFinder(props: ChatFinderProps) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (props.tab === 'search') inputRef.current?.select()
  }, [props.tab])

  const results = useMemo(() => searchMessages(props.messages, query), [props.messages, query])

  return (
    <div className="finder" role="dialog" aria-label={props.tab === 'search' ? 'Search this chat' : props.tab === 'chapters' ? 'Chapters' : 'Bookmarks'}>
      <div className="finder-head">
        <div className="finder-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={props.tab === 'search'}
            className={`finder-tab${props.tab === 'search' ? ' active' : ''}`}
            onClick={() => props.onTab('search')}
          >
            <Search size={14} /> Search
          </button>
          <button
            role="tab"
            aria-selected={props.tab === 'bookmarks'}
            className={`finder-tab${props.tab === 'bookmarks' ? ' active' : ''}`}
            onClick={() => props.onTab('bookmarks')}
          >
            <Bookmark size={14} /> Bookmarks
            {props.bookmarks.length > 0 && <span className="tab-count">{props.bookmarks.length}</span>}
          </button>
          <button
            role="tab"
            aria-selected={props.tab === 'chapters'}
            className={`finder-tab${props.tab === 'chapters' ? ' active' : ''}`}
            onClick={() => props.onTab('chapters')}
          >
            <LibraryBig size={14} /> Chapters
            {props.chapterCount > 1 && <span className="tab-count">{props.chapterCount}</span>}
          </button>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Close (Esc)">
          <X size={15} />
        </button>
      </div>

      {props.tab === 'search' ? (
        <>
          <div className="finder-search">
            <Search size={14} className="finder-search-icon" />
            <input
              ref={inputRef}
              className="input"
              autoFocus
              value={query}
              placeholder="Search this chat…"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  if (query) setQuery('')
                  else props.onClose()
                } else if (e.key === 'Enter' && results.length) {
                  e.preventDefault()
                  // Enter goes to the newest match, the one you most likely mean.
                  props.onJump(results[0].message.id, true)
                }
              }}
            />
          </div>
          <div className="finder-list">
            {!query.trim() ? (
              <p className="finder-empty muted small">Type a word or a name. Searches every message in the story on screen.</p>
            ) : results.length === 0 ? (
              <p className="finder-empty muted small">Nothing found for “{query.trim()}”.</p>
            ) : (
              <>
                <p className="finder-count muted small">
                  {results.length >= MAX_RESULTS ? `${MAX_RESULTS}+` : results.length} message{results.length === 1 ? '' : 's'} · newest first
                </p>
                {results.map((r) => (
                  <button key={r.message.id} className="finder-item" onClick={() => props.onJump(r.message.id, true)}>
                    <span className="finder-item-meta small">
                      <b>{who(r.message, props.userName)}</b>
                      <span className="muted">message {r.index + 1}</span>
                    </span>
                    <span className="finder-item-text small">
                      <Highlighted text={r.snippet} query={query} />
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>
        </>
      ) : props.tab === 'chapters' ? (
        props.chapters
      ) : (
        <div className="finder-list">
          {props.bookmarks.length === 0 ? (
            <p className="finder-empty muted small">
              No bookmarks yet. Use the <Bookmark size={12} /> button on a message to keep a big moment here.
            </p>
          ) : (
            props.bookmarks.map((b) => (
              <BookmarkItem
                key={b.id}
                bookmark={b}
                name={b.role === 'user' ? props.userName : 'Narrator'}
                onJump={() => props.onJump(b.messageId, b.onScreen)}
                onRename={(label) => props.onRename(b, label)}
                onRemove={() => props.onRemove(b)}
              />
            ))
          )}
        </div>
      )}
    </div>
  )
}

function BookmarkItem({
  bookmark,
  name,
  onJump,
  onRename,
  onRemove
}: {
  bookmark: BookmarkView
  name: string
  onJump: () => void
  onRename: (label: string) => void
  onRemove: () => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const save = () => {
    if (editing !== null && editing.trim() !== bookmark.label) onRename(editing)
    setEditing(null)
  }
  return (
    <div className={`finder-bookmark${bookmark.onScreen ? '' : ' elsewhere'}`}>
      {editing !== null ? (
        <div className="finder-bookmark-edit">
          <input
            className="input"
            autoFocus
            value={editing}
            maxLength={120}
            placeholder="Name this moment, like “The rooftop confession”"
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save()
              if (e.key === 'Escape') {
                e.stopPropagation()
                setEditing(null)
              }
            }}
          />
          <button className="icon-button tiny" onClick={save} title="Save the name">
            <Check size={14} />
          </button>
        </div>
      ) : (
        <button className="finder-item" onClick={onJump} title={bookmark.onScreen ? 'Go to this moment' : 'Switch to the version of the story with this moment'}>
          <span className="finder-item-meta small">
            <Bookmark size={12} className="finder-bookmark-icon" />
            <b>{bookmark.label || name}</b>
            {!bookmark.onScreen && <span className="pill subtle">other version</span>}
          </span>
          <span className="finder-item-text small muted">{bookmark.preview || '(empty message)'}</span>
        </button>
      )}
      {editing === null && (
        <span className="finder-bookmark-actions">
          <button className="icon-button tiny" onClick={() => setEditing(bookmark.label)} title="Name this bookmark">
            <Pencil size={13} />
          </button>
          <button className="icon-button tiny danger-hover" onClick={onRemove} title="Remove the bookmark (the message stays)">
            <Trash2 size={13} />
          </button>
        </span>
      )}
    </div>
  )
}

/** Who wrote a message, for the result list. */
function who(m: MessageView, userName: string): string {
  if (m.role === 'user') return m.speakerName ?? userName
  return 'Narrator'
}

/** The text with every query word marked. */
function Highlighted({ text, query }: { text: string; query: string }) {
  const words = query
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!words.length) return <>{text}</>
  const parts = text.split(new RegExp(`(${words.join('|')})`, 'gi'))
  return (
    <>
      {parts.map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>))}
    </>
  )
}
