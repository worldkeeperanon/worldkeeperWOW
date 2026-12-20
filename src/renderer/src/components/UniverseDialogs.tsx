import { useState } from 'react'
import type { UniverseSummary } from '@shared/types'
import { DESCRIPTION_MAX, NAME_MAX, validateUniverseFields } from '@shared/validation'
import { Modal } from './Modal'

interface DetailsDialogProps {
  mode: 'create' | 'edit'
  initial?: UniverseSummary
  onCancel: () => void
  onSubmit: (name: string, description: string) => Promise<void>
}

/** Used both for "New universe" and "Edit details". */
export function UniverseDetailsDialog({ mode, initial, onCancel, onSubmit }: DetailsDialogProps) {
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    const problem = validateUniverseFields(name, description)
    if (problem) return setError(problem)
    setBusy(true)
    try {
      await onSubmit(name, description)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={mode === 'create' ? 'New universe' : 'Edit universe details'}
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button primary" onClick={submit} disabled={busy || !name.trim()}>
            {mode === 'create' ? 'Create universe' : 'Save'}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label className="field">
          <span className="field-label">Name</span>
          <input
            className="input"
            autoFocus
            maxLength={NAME_MAX}
            value={name}
            placeholder="e.g. The Shattered Isles"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">Description</span>
          <textarea
            className="input textarea"
            rows={5}
            maxLength={DESCRIPTION_MAX}
            value={description}
            placeholder="A short summary of the setting, tone and premise."
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        {mode === 'create' && (
          <p className="hint">Each universe gets its own folder and database. Nothing is shared between universes.</p>
        )}
        {error && <p className="form-error">{error}</p>}
      </form>
    </Modal>
  )
}

interface DeleteDialogProps {
  universe: UniverseSummary
  onCancel: () => void
  onConfirm: () => Promise<void>
}

/** Deleting asks the user to type the universe's name, so it cannot happen by accident. */
export function DeleteUniverseDialog({ universe, onCancel, onConfirm }: DeleteDialogProps) {
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const matches = typed.trim() === universe.name

  const confirm = async () => {
    setBusy(true)
    try {
      await onConfirm()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Delete universe"
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button danger" disabled={!matches || busy} onClick={confirm}>
            Delete universe
          </button>
        </>
      }
    >
      <p>
        This removes <strong>{universe.name}</strong> and its entire database: characters, history,
        conversations and memories.
      </p>
      <p className="hint">The folder is moved to the Windows Recycle Bin, so it can be restored from there.</p>
      <label className="field">
        <span className="field-label">
          Type <strong>{universe.name}</strong> to confirm
        </span>
        <input
          className="input"
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && matches && void confirm()}
        />
      </label>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
