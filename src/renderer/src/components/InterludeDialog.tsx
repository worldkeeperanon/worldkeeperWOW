import { useEffect, useState } from 'react'
import { Hourglass } from 'lucide-react'
import type { DiaryCharacter } from '@shared/types'
import { Modal } from './Modal'
import { api, call } from '../api'

interface Props {
  conversationId: string
  userName: string
  onClose: () => void
  /** Starts writing. focus = what it should be about; empty = the narrator chooses. */
  onWrite: (focus: string) => void
}

/**
 * "Meanwhile...": asks what the scene elsewhere should be about. Leaving it empty lets
 * the narrator choose. The scene is then written into the chat like a reply.
 */
export function InterludeDialog({ conversationId, userName, onClose, onWrite }: Props) {
  const [focus, setFocus] = useState('')
  const [cast, setCast] = useState<DiaryCharacter[]>([])

  useEffect(() => {
    void call(api.diaryCharacters(conversationId))
      .then((list) => setCast(list.filter((c) => c.inStory).slice(0, 10)))
      .catch(() => setCast([]))
  }, [conversationId])

  const ideas = [
    'The villains plotting their next move',
    `A friend worrying about ${userName}`,
    `People talking about what ${userName} just did`,
    'A rival hearing the news',
    'Something stirring that nobody has noticed yet'
  ]

  return (
    <Modal
      title="Meanwhile…"
      onClose={onClose}
      footer={
        <>
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={() => onWrite(focus.trim())} autoFocus>
            <Hourglass size={14} /> {focus.trim() ? 'Write this scene' : 'Surprise me'}
          </button>
        </>
      }
    >
      <p className="muted small interlude-intro">
        The narrator cuts away to a short scene somewhere else, happening at the same time. {userName} is not there and
        won't know what happened, unless the story reveals it later. It goes into the chat like a reply, so you can reroll,
        edit or delete it.
      </p>
      <label className="field">
        <span className="field-label">What should it be about? (optional)</span>
        <textarea
          className="input textarea"
          rows={2}
          value={focus}
          maxLength={500}
          placeholder="Leave empty and the narrator picks something that fits the story."
          onChange={(e) => setFocus(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              onWrite(focus.trim())
            }
          }}
        />
      </label>
      <div className="interlude-ideas">
        {ideas.map((idea) => (
          <button key={idea} className="story-chip" onClick={() => setFocus(idea)}>
            {idea}
          </button>
        ))}
      </div>
      {cast.length > 0 && (
        <>
          <div className="field-label interlude-cast-label">Or follow someone from the story</div>
          <div className="interlude-ideas">
            {cast.map((c) => (
              <button key={c.characterId} className="story-chip with-face" onClick={() => setFocus(`What ${c.name} is doing right now`)}>
                {c.portraitUrl ? <img src={c.portraitUrl} alt="" draggable={false} /> : <span className="story-chip-mono">{c.name.slice(0, 1)}</span>}
                {c.name}
              </button>
            ))}
          </div>
        </>
      )}
    </Modal>
  )
}
