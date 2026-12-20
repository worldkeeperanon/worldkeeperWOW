import { useState } from 'react'
import type { MemoryFields, MemoryKind } from '@shared/types'
import { MEMORY_FIELDS, MEMORY_KIND_LABELS, THREAD_TYPES } from '@shared/memoryFields'
import { Modal } from './Modal'

/** Fields that name one saved character, place or group, so the box can suggest names. */
const NAME_FIELDS: Record<string, 'people' | 'places' | 'any'> = {
  from: 'people',
  to: 'people',
  character: 'people',
  inside: 'places',
  where: 'places',
  subject: 'any',
  about: 'any'
}

/** Kinds that are permanent history: saving an edit adds a new version. */
const VERSIONED: MemoryKind[] = ['event', 'world_state', 'knowledge']

export interface NameLists {
  characters: string[]
  places: string[]
  factions: string[]
}

interface Props {
  kind: MemoryKind
  /** The current values when editing; missing when adding. */
  initial?: MemoryFields
  names: NameLists
  onSave: (fields: MemoryFields) => Promise<void>
  onClose: () => void
}

/** The form for adding or editing a memory by hand. */
export function MemoryEditorDialog({ kind, initial, names, onSave, onClose }: Props) {
  const specs = MEMORY_FIELDS[kind]
  const [fields, setFields] = useState<MemoryFields>(
    () =>
      initial ??
      Object.fromEntries(
        specs.map((s) => [
          s.key,
          kind === 'knowledge' && s.key === 'accurate' ? 'unknown' : kind === 'thread' && s.key === 'status' ? 'open' : ''
        ])
      )
  )
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const label = MEMORY_KIND_LABELS[kind].toLowerCase()
  const missing = specs.some((s) => s.required && !fields[s.key]?.trim())

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      await onSave(fields)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  const suggestions = (key: string): string[] => {
    const which = NAME_FIELDS[key]
    if (which === 'people') return key === 'character' ? names.characters : [...names.characters, ...names.factions]
    if (which === 'places') return names.places
    if (which === 'any') return [...(key === 'subject' ? ['world'] : []), ...names.characters, ...names.places, ...names.factions]
    if (kind === 'thread' && key === 'type') return [...THREAD_TYPES]
    return []
  }

  return (
    <Modal
      title={initial ? `Edit ${label}` : `Add a ${label}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || missing} onClick={() => void save()}>
            {initial ? 'Save changes' : 'Add to world'}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!missing) void save()
        }}
      >
        {specs.map((spec, i) => {
          // A thread's ending only matters once it is resolved.
          if (kind === 'thread' && spec.key === 'resolution' && fields.status !== 'resolved') return null
          const list = suggestions(spec.key)
          const id = `editor-${spec.key}`
          return (
            <label key={spec.key} className="field">
              <span className="field-label">
                {spec.label}
                {spec.required && ' *'}
              </span>
              {kind === 'thread' && spec.key === 'status' ? (
                <select
                  className="input"
                  value={fields.status === 'resolved' ? 'resolved' : 'open'}
                  onChange={(e) => setFields({ ...fields, status: e.target.value })}
                >
                  <option value="open">Open: the narrator keeps it alive</option>
                  <option value="resolved">Resolved: it has been paid off</option>
                </select>
              ) : kind === 'knowledge' && spec.key === 'accurate' ? (
                <select
                  className="input"
                  value={fields.accurate || 'unknown'}
                  onChange={(e) => setFields({ ...fields, accurate: e.target.value })}
                >
                  <option value="unknown">Unknown</option>
                  <option value="yes">Yes, it is true</option>
                  <option value="no">No, they are wrong</option>
                </select>
              ) : spec.multiline ? (
                <textarea
                  className="input textarea"
                  rows={kind === 'lore' || spec.key === 'summary' ? 6 : 3}
                  value={fields[spec.key] ?? ''}
                  autoFocus={i === 0}
                  onChange={(e) => setFields({ ...fields, [spec.key]: e.target.value })}
                />
              ) : (
                <>
                  <input
                    className="input"
                    value={fields[spec.key] ?? ''}
                    autoFocus={i === 0}
                    list={list.length ? id : undefined}
                    onChange={(e) => setFields({ ...fields, [spec.key]: e.target.value })}
                  />
                  {list.length > 0 && (
                    <datalist id={id}>
                      {[...new Set(list)].map((n) => (
                        <option key={n} value={n} />
                      ))}
                    </datalist>
                  )}
                </>
              )}
              {spec.hint && !(kind === 'thread' && spec.key === 'status') && <span className="hint">{spec.hint}</span>}
            </label>
          )
        })}
        <button type="submit" hidden />
      </form>
      {initial && (
        <p className="hint">
          {VERSIONED.includes(kind)
            ? 'This is part of the world’s history, so saving adds a new version. The old one stays in History.'
            : 'The old version is kept in History, so you can bring it back.'}
        </p>
      )}
      {!initial && <p className="hint">It joins the world straight away, marked “Added by you”.</p>}
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
