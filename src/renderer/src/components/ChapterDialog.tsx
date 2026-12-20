import { useEffect, useRef, useState } from 'react'
import { Sparkles, Square } from 'lucide-react'
import { Modal } from './Modal'
import { api, call } from '../api'
import { chapterWord } from '@shared/chapters'

interface Props {
  conversationId: string
  number: number
  /** The message the chapter ends with. */
  endMessageId: string
  endPreview: string
  /** True when the break already exists (editing), false when ending a chapter now. */
  existing: boolean
  initialTitle: string
  initialSummary: string
  onSave: (title: string, summary: string) => Promise<void>
  onClose: () => void
}

/**
 * End a chapter (or edit one): its title and a short summary. "Suggest with AI" asks
 * the AI to read just this chapter and propose both; nothing is saved until you press Save.
 */
export function ChapterDialog(props: Props) {
  const [title, setTitle] = useState(props.initialTitle)
  const [summary, setSummary] = useState(props.initialSummary)
  const [asking, setAsking] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const askingRef = useRef<string | null>(null)
  askingRef.current = asking
  // Closing the window stops a suggestion that is still being written.
  useEffect(() => () => void (askingRef.current && call(api.stopGeneration(askingRef.current))), [])

  const suggest = async () => {
    const requestId = crypto.randomUUID()
    setAsking(requestId)
    setError(null)
    try {
      const s = await call(api.suggestChapter({ requestId, conversationId: props.conversationId, endMessageId: props.endMessageId }))
      if (askingRef.current !== requestId) return
      if (s) {
        if (s.title) setTitle(s.title)
        if (s.summary) setSummary(s.summary)
      }
    } catch (e) {
      if (askingRef.current === requestId) setError((e as Error).message)
    } finally {
      setAsking((a) => (a === requestId ? null : a))
    }
  }
  const stop = () => {
    if (asking) void call(api.stopGeneration(asking))
    setAsking(null)
  }
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await props.onSave(title, summary)
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  return (
    <Modal
      title={props.existing ? `${chapterWord(props.number)}` : `End ${chapterWord(props.number)}`}
      onClose={props.onClose}
      footer={
        <>
          <button className="button" onClick={props.onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={() => void save()} disabled={saving || !!asking}>
            {props.existing ? 'Save' : 'End the chapter'}
          </button>
        </>
      }
    >
      <p className="muted small chapter-dialog-intro">
        {props.existing ? 'This chapter ends with:' : 'The chapter ends with this message, and the next one you send starts a new chapter:'}
      </p>
      <blockquote className="chapter-end-quote small">{props.endPreview || '(empty message)'}</blockquote>
      <label className="field">
        <span className="field-label">Title</span>
        <input
          className="input"
          value={title}
          maxLength={120}
          autoFocus
          placeholder="Like “The rooftop” (you can leave it empty)"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !asking && void save()}
        />
      </label>
      <label className="field">
        <span className="field-label">What happened in this chapter</span>
        <textarea
          className="input textarea"
          rows={5}
          value={summary}
          maxLength={2000}
          placeholder="A few sentences, for the chapter list, Previously on… and the story book's contents. Only for you: the narrator doesn't read it."
          onChange={(e) => setSummary(e.target.value)}
        />
      </label>
      <div className="row chapter-suggest-row">
        {asking ? (
          <>
            <span className="typing"><i /><i /><i /></span>
            <span className="small muted">Reading the chapter…</span>
            <button className="button small" onClick={stop}>
              <Square size={12} /> Stop
            </button>
          </>
        ) : (
          <button className="button small" onClick={() => void suggest()} title="The AI reads only this chapter and suggests a title and summary">
            <Sparkles size={13} /> Suggest with AI
          </button>
        )}
      </div>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
