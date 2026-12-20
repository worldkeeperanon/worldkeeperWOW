import { useState } from 'react'
import type { CharacterCard, CharacterCardInput } from '@shared/types'
import { CHARACTER_NAME_MAX } from '@shared/validation'
import { Modal } from './Modal'

export const EMPTY_CARD: CharacterCardInput = {
  name: '',
  description: '',
  personality: '',
  scenario: '',
  greeting: '',
  exampleDialogue: ''
}

/** The form fields of a character card. Shared by the "New chat" and "Edit character" dialogs. */
export function CharacterFields({
  card,
  onChange,
  autoFocus
}: {
  card: CharacterCardInput
  onChange: (card: CharacterCardInput) => void
  autoFocus?: boolean
}) {
  const set = (key: keyof CharacterCardInput) => (e: { target: { value: string } }) =>
    onChange({ ...card, [key]: e.target.value })
  return (
    <>
      <label className="field">
        <span className="field-label">Name</span>
        <input className="input" autoFocus={autoFocus} maxLength={CHARACTER_NAME_MAX} value={card.name} onChange={set('name')} placeholder="e.g. Mira Vance" />
      </label>
      <label className="field">
        <span className="field-label">Description</span>
        <textarea className="input textarea" rows={3} value={card.description} onChange={set('description')} placeholder="Appearance, background, what they do." />
      </label>
      <label className="field">
        <span className="field-label">Personality</span>
        <textarea className="input textarea" rows={2} value={card.personality} onChange={set('personality')} placeholder="How they think, talk and behave." />
      </label>
      <label className="field">
        <span className="field-label">Scenario</span>
        <textarea className="input textarea" rows={2} value={card.scenario} onChange={set('scenario')} placeholder="Where and how the roleplay starts." />
      </label>
      <label className="field">
        <span className="field-label">Greeting (first message, optional)</span>
        <textarea className="input textarea" rows={3} value={card.greeting} onChange={set('greeting')} placeholder="*She looks up from the map.* You're late." />
      </label>
      <label className="field">
        <span className="field-label">Example dialogue (optional)</span>
        <textarea className="input textarea" rows={3} value={card.exampleDialogue} onChange={set('exampleDialogue')} placeholder="A few lines showing how they speak." />
      </label>
      <p className="hint">
        You can write <span className="mono">{'{{char}}'}</span> and <span className="mono">{'{{user}}'}</span>; they
        are replaced with the character's name and yours.
      </p>
    </>
  )
}

/** Edit an existing character card. Changes are kept in the universe's history. */
export function CharacterDialog({
  character,
  onCancel,
  onSave
}: {
  character: CharacterCard
  onCancel: () => void
  onSave: (card: CharacterCardInput) => Promise<void>
}) {
  const [card, setCard] = useState<CharacterCardInput>(character)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    try {
      await onSave(card)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Edit ${character.name}`}
      wide
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button primary" onClick={save} disabled={busy || !card.name.trim()}>
            Save character
          </button>
        </>
      }
    >
      <CharacterFields card={card} onChange={setCard} autoFocus />
      <p className="hint">Changes apply to every chat with this character. The old version is kept in the history.</p>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
