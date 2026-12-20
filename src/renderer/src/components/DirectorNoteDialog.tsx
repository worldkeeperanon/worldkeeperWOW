import { useState } from 'react'
import { DIRECTOR_NOTE_MAX } from '@shared/validation'
import { Modal } from './Modal'

/** Ideas you can click to add to the note. */
const IDEAS = [
  'The person who arrives next is (name): introduce them by name.',
  'Keep it a slow burn: no confessions yet.',
  'Make this scene tense and quiet.',
  'More humour and banter between characters.',
  'Keep replies short: two or three paragraphs.',
  'Describe the fight in vivid, clear detail.',
  'It is late at night and raining.',
  'Let the side characters take the lead for a while.',
  'Give me a twist I would not expect.'
]

interface Props {
  initial: string
  userName: string
  onClose: () => void
  onSave: (note: string) => Promise<void>
}

/**
 * The director's note: a short steering note for the narrator in one chat. It is
 * sent with every reply (at the end of the prompt) until you change or clear it, and
 * never shows up in the story.
 */
export function DirectorNoteDialog({ initial, userName, onClose, onSave }: Props) {
  const [text, setText] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (value: string) => {
    setSaving(true)
    setError(null)
    try {
      await onSave(value)
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  const addIdea = (idea: string) => setText((t) => (t.trim() ? `${t.trim()}\n${idea}` : idea))

  return (
    <Modal
      title="Director's note"
      onClose={onClose}
      footer={
        <>
          {initial && (
            <button className="button" onClick={() => void save('')} disabled={saving} style={{ marginRight: 'auto' }}>
              Clear note
            </button>
          )}
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={() => void save(text)} disabled={saving || text.trim() === initial.trim()}>
            Save note
          </button>
        </>
      }
    >
      <p className="muted small">
        Steer the story without writing it into the chat. The narrator reads this note with every reply in this chat,
        right after {userName}'s newest message, until you change or clear it.
      </p>
      <textarea
        className="input director-note-input"
        rows={5}
        autoFocus
        maxLength={DIRECTOR_NOTE_MAX}
        value={text}
        placeholder="For example: Keep it a slow burn. The captain is away on patrol tonight."
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void save(text)
          }
        }}
      />
      <div className="director-note-meta small muted">
        {text.length.toLocaleString()} / {DIRECTOR_NOTE_MAX.toLocaleString()} · Ctrl+Enter saves
      </div>
      <span className="field-label">Ideas</span>
      <div className="director-ideas">
        {IDEAS.map((idea) => (
          <button key={idea} type="button" className="chip-button" onClick={() => addIdea(idea)}>
            + {idea}
          </button>
        ))}
      </div>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
