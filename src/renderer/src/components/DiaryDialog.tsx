import { useCallback, useEffect, useRef, useState } from 'react'
import { Lock, NotebookPen, Square, Trash2 } from 'lucide-react'
import type { DiaryCharacter, DiaryEntryView } from '@shared/types'
import { api, call } from '../api'
import { formatDate } from '../format'
import { Modal } from './Modal'
import { Portrait } from './Portrait'
import type { Notify } from './Toasts'

interface Props {
  conversationId: string
  userName: string
  /** Whose diary to open first (null = the first one in the list). */
  initialCharacterId: string | null
  notify: Notify
  onClose: () => void
}

/**
 * Character diaries: read what a character privately thinks about the story so far.
 * Each entry is written by the AI on request, in the character's own voice, from what
 * they know and how they feel about you. Entries stay with the chat; the narrator
 * never reads them, so they never change the story.
 */
export function DiaryDialog({ conversationId, userName, initialCharacterId, notify, onClose }: Props) {
  const [people, setPeople] = useState<DiaryCharacter[] | null>(null)
  const [who, setWho] = useState<string | null>(initialCharacterId)
  const [entries, setEntries] = useState<DiaryEntryView[]>([])
  const [writing, setWriting] = useState<{ requestId: string; text: string } | null>(null)
  const writingRef = useRef(writing)
  writingRef.current = writing
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)

  const loadPeople = useCallback(() => {
    void call(api.diaryCharacters(conversationId))
      .then((list) => {
        setPeople(list)
        setWho((current) => current ?? list[0]?.characterId ?? null)
      })
      .catch((e: Error) => notify(e.message, 'error'))
  }, [conversationId, notify])
  useEffect(loadPeople, [loadPeople])

  useEffect(() => {
    if (!who) return setEntries([])
    setConfirmDelete(null)
    void call(api.diaryEntries(conversationId, who))
      .then(setEntries)
      .catch((e: Error) => notify(e.message, 'error'))
  }, [conversationId, who, notify])

  // The entry fills in as the AI writes it.
  useEffect(
    () =>
      api.onChatStream((event) => {
        const current = writingRef.current
        if (current && current.requestId === event.requestId) setWriting({ ...current, text: event.text })
      }),
    []
  )

  // Closing the window while an entry is being written stops it.
  useEffect(
    () => () => {
      const current = writingRef.current
      if (current) void call(api.stopGeneration(current.requestId)).catch(() => {})
    },
    []
  )

  const person = people?.find((p) => p.characterId === who) ?? null

  const write = async () => {
    if (!who || writing) return
    const job = { requestId: crypto.randomUUID(), text: '' }
    setWriting(job)
    try {
      const entry = await call(api.writeDiary({ requestId: job.requestId, conversationId, characterId: who }))
      if (entry) {
        if (entry.characterId === who) setEntries((list) => [entry, ...list])
        loadPeople()
      }
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setWriting(null)
    }
  }

  const remove = async (id: string) => {
    try {
      await call(api.deleteDiaryEntry(conversationId, id))
      setEntries((list) => list.filter((e) => e.id !== id))
      setConfirmDelete(null)
      loadPeople()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  const listed = people ? (showAll ? people : people.filter((p) => p.inStory || p.entries > 0 || p.characterId === who)) : []
  const hidden = people ? people.length - listed.length : 0
  const first = person?.name ?? ''

  return (
    <Modal
      title="Character diaries"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="diary-private small muted">
            <Lock size={12} /> Private: the narrator never reads these, so they don't change the story.
          </span>
          <button className="button" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {!people ? (
        <p className="muted">Loading…</p>
      ) : people.length === 0 ? (
        <p className="muted">
          There are no characters in World memory yet. Press <strong>Find memories</strong> in the chat, or add characters in
          World memory, and they can start keeping diaries.
        </p>
      ) : (
        <div className="diary-layout">
          <div className="diary-people" role="listbox" aria-label="Characters">
            {listed.map((p) => (
              <button
                key={p.characterId}
                role="option"
                aria-selected={p.characterId === who}
                className={`diary-person${p.characterId === who ? ' active' : ''}`}
                onClick={() => !writing && setWho(p.characterId)}
                disabled={!!writing && p.characterId !== who}
              >
                <Portrait url={p.portraitUrl} name={p.name} seed={p.name.toLowerCase()} className="diary-face" />
                <span className="diary-person-name">{p.name}</span>
                {p.entries > 0 && <span className="diary-count">{p.entries}</span>}
              </button>
            ))}
            {hidden > 0 && (
              <button className="diary-more small" onClick={() => setShowAll(true)}>
                Show {hidden} more not in this story yet
              </button>
            )}
          </div>

          <div className="diary-book">
            {person && (
              <div className="diary-head">
                <div>
                  <h3 className="diary-title">{person.name}'s diary</h3>
                  <span className="small muted">
                    What {first} privately thinks about the story so far{entries.length ? '' : `, and about ${userName}`}.
                  </span>
                </div>
                {writing ? (
                  <button className="button small" onClick={() => void call(api.stopGeneration(writing.requestId))}>
                    <Square size={13} /> Stop
                  </button>
                ) : (
                  <button className="button small primary" onClick={() => void write()}>
                    <NotebookPen size={14} /> {entries.length ? 'Write a new entry' : `Ask ${first} to write`}
                  </button>
                )}
              </div>
            )}

            <div className="diary-pages">
              {writing && (
                <article className="diary-page writing">
                  {writing.text ? <DiaryText text={writing.text} /> : <span className="typing"><i /><i /><i /></span>}
                  <div className="diary-page-foot small muted">{first} is writing…</div>
                </article>
              )}
              {entries.length === 0 && !writing && person && (
                <div className="diary-empty muted">
                  <NotebookPen size={28} />
                  <p>
                    No entries yet. Ask {first} to write about what has happened so far. Each new entry picks up where the
                    last one left off.
                  </p>
                </div>
              )}
              {entries.map((e) => (
                <article key={e.id} className="diary-page">
                  <DiaryText text={e.content} />
                  <div className="diary-page-foot small muted">
                    <span>Written {formatDate(e.createdAt)}</span>
                    {confirmDelete === e.id ? (
                      <span className="diary-confirm">
                        Delete this entry for good?
                        <button className="button small danger" onClick={() => void remove(e.id)}>
                          Delete
                        </button>
                        <button className="button small" onClick={() => setConfirmDelete(null)}>
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button className="icon-button tiny danger-hover" onClick={() => setConfirmDelete(e.id)} title="Delete this entry" disabled={!!writing}>
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** A diary entry: the first short line is its heading, the rest are paragraphs. */
function DiaryText({ text }: { text: string }) {
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean)
  const heading = lines.length > 1 && lines[0].length <= 60 ? lines[0].replace(/^[#*_\s]+|[*_\s]+$/g, '') : null
  const body = heading ? lines.slice(1) : lines
  return (
    <div className="diary-text">
      {heading && <div className="diary-heading">{heading}</div>}
      {body.map((p, i) => (
        <p key={i}>{p.replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|\s)\*([^*]+)\*(?=\s|$|[.,!?])/g, '$1$2')}</p>
      ))}
    </div>
  )
}
