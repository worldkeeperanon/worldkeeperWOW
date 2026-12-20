import { useEffect, useState } from 'react'
import type { NarratorProfile, NewConversationInput } from '@shared/types'
import { CONVERSATION_TITLE_MAX } from '@shared/validation'
import { api, call } from '../api'
import { Modal } from './Modal'
import { PersonaFields, type PlayerForm } from './PersonaFields'

/**
 * Starts a narrator chat. The narrator itself is set up once per universe (on the
 * Narrator page); here you only choose who YOU are and, optionally, how it begins.
 */
export function NewChatDialog({
  onCancel,
  onCreate
}: {
  onCancel: () => void
  onCreate: (input: NewConversationInput) => Promise<void>
}) {
  const [narrator, setNarrator] = useState<NarratorProfile | null>(null)
  const [title, setTitle] = useState('')
  const [player, setPlayer] = useState<PlayerForm>(() => ({
    persona: null,
    userName: localStorage.getItem('worldkeeper.userName') ?? '',
    userPersona: ''
  }))
  const [openingScene, setOpeningScene] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void call(api.getNarrator()).then(setNarrator).catch(() => setNarrator(null))
  }, [])

  const create = async () => {
    setBusy(true)
    try {
      if (!player.persona && player.userName.trim()) localStorage.setItem('worldkeeper.userName', player.userName.trim())
      await onCreate({ title, ...player, openingScene })
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title="New story"
      wide
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button primary" onClick={create} disabled={busy || !player.userName.trim()}>
            Start story
          </button>
        </>
      }
    >
      <p className="muted small">
        The narrator tells the story and plays every character in this universe. You play one character: yourself.
      </p>
      <label className="field">
        <span className="field-label">Story title (optional)</span>
        <input
          className="input"
          maxLength={CONVERSATION_TITLE_MAX}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. The night crossing"
        />
      </label>
      <PersonaFields value={player} onChange={setPlayer} autoFocus />
      <label className="field">
        <span className="field-label">Opening scene (optional)</span>
        <textarea
          className="input textarea"
          rows={4}
          value={openingScene}
          onChange={(e) => setOpeningScene(e.target.value)}
          placeholder={
            narrator?.defaultOpening
              ? "Leave empty to use this universe's default opening (set on the Narrator page)."
              : 'Where and how the story begins. Written as the narrator’s first message. Leave empty to start by writing yourself.'
          }
        />
      </label>
      {narrator && !narrator.premise && (
        <p className="hint">Tip: fill in World &amp; lore on the Narrator page (the AI can write it for you) so the narrator knows this world.</p>
      )}
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
