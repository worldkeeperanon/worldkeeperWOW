import { useEffect, useState } from 'react'
import type { MemoryFields, MemoryHistoryEntry, MemoryKind } from '@shared/types'
import { MEMORY_FIELDS } from '@shared/memoryFields'
import { api, call } from '../api'
import { formatRelative } from '../format'
import { Modal } from './Modal'

const BY: Record<MemoryHistoryEntry['by'], string> = {
  you: 'by you',
  ai: 'by the AI, approved by you',
  import: 'from an import, approved by you',
  app: 'by Worldkeeper',
  unknown: ''
}
const CHANGE: Record<MemoryHistoryEntry['change'], string> = {
  create: 'Saved',
  update: 'Changed',
  archive: 'Removed',
  restore: 'Restored',
  move: 'Moved on the Timeline'
}

interface Props {
  kind: MemoryKind
  id: string
  title: string
  /** Saves an earlier version as the newest one. Missing for removed memories. */
  onUseVersion?: (fields: MemoryFields) => Promise<void>
  onClose: () => void
}

/** Every saved version of one memory, newest first. */
export function MemoryHistoryDialog({ kind, id, title, onUseVersion, onClose }: Props) {
  const [entries, setEntries] = useState<MemoryHistoryEntry[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    call(api.getMemoryHistory(kind, id))
      .then(setEntries)
      .catch((e: Error) => setError(e.message))
  }, [kind, id])

  // The newest entry that holds a version is the current one.
  const currentIndex = entries?.findIndex((e) => e.fields) ?? -1

  const use = async (fields: MemoryFields) => {
    if (!onUseVersion) return
    try {
      await onUseVersion(fields)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <Modal
      title={`History of “${title}”`}
      onClose={onClose}
      wide
      footer={
        <button className="button" onClick={onClose}>
          Close
        </button>
      }
    >
      {error && <p className="form-error">{error}</p>}
      {entries && (
        <ol className="history-list">
          {entries.map((e, i) => (
            <li key={i} className="history-entry">
              <div className="history-head">
                <strong>{CHANGE[e.change]}</strong>
                <span className="muted small">
                  {[BY[e.by], e.at ? formatRelative(e.at) : ''].filter(Boolean).join(' · ')}
                </span>
                {i === currentIndex && <span className="pill subtle">current</span>}
                {e.fields && i !== currentIndex && onUseVersion && (
                  <button className="button small history-use" onClick={() => void use(e.fields!)}>
                    Use this version
                  </button>
                )}
              </div>
              {e.fields && (
                <dl className="proposal-fields">
                  {MEMORY_FIELDS[kind]
                    .filter((s) => e.fields![s.key])
                    .map((s) => (
                      <div key={s.key} className="proposal-field">
                        <dt>{s.label}</dt>
                        <dd>{e.fields![s.key]}</dd>
                      </div>
                    ))}
                </dl>
              )}
            </li>
          ))}
        </ol>
      )}
      <p className="hint">Nothing here is ever erased. Using an old version saves it again as the newest one.</p>
    </Modal>
  )
}
