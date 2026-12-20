import { useEffect, useState } from 'react'
import { Pencil } from 'lucide-react'
import type { ContextStatus, ContextSummaryView } from '@shared/types'
import { api, call } from '../api'
import { Modal } from './Modal'
import { contextSplit } from '../contextSplit'

interface StoryDialogProps {
  conversationId: string
  status: ContextStatus
  busy: boolean
  onClose: () => void
  onRefresh: () => void
  /** Called after you saved an edited summary. */
  onSaved: () => void
}

const KIND_LABEL: Record<ContextSummaryView['kind'], string> = {
  automatic: 'Written automatically',
  manual: 'Written when you pressed Refresh context',
  edit: 'Edited by you'
}

/**
 * "Story so far": the summary the AI gets in place of the older messages, how full
 * the context is, and every earlier version of the summary.
 */
export function StoryDialog({ conversationId, status, busy, onClose, onRefresh, onSaved }: StoryDialogProps) {
  const [versions, setVersions] = useState<ContextSummaryView[]>([])
  const [shown, setShown] = useState<ContextSummaryView | null>(status.summary)
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void call(api.listContextSummaries(conversationId))
      .then(setVersions)
      .catch((e: Error) => setError(e.message))
  }, [conversationId, status.summary?.id])

  useEffect(() => setShown(status.summary), [status.summary])

  const inUse = shown && status.summary && shown.id === status.summary.id

  const save = async () => {
    if (!status.summary || editing === null) return
    try {
      await call(api.editContextSummary(conversationId, status.summary.id, editing))
      setEditing(null)
      onSaved()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <Modal
      title="Story so far"
      wide
      onClose={onClose}
      footer={
        editing !== null ? (
          <>
            <button className="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="button primary" onClick={save} disabled={!editing.trim()}>
              Save as new version
            </button>
          </>
        ) : (
          <>
            <button
              className="button"
              onClick={onRefresh}
              disabled={busy || status.running || !status.canRollover}
              title={status.canRollover ? 'Sum up older messages now' : 'There are not enough new messages to sum up yet'}
            >
              Refresh context now
            </button>
            <button className="button primary" onClick={onClose}>
              Close
            </button>
          </>
        )
      }
    >
      <div className="context-meter-row">
        <div className="context-meter big" title={`${status.usedTokens.toLocaleString()} of ${status.budgetTokens.toLocaleString()} tokens`}>
          <span
            className={`context-meter-fill${status.percent >= status.thresholdPercent ? ' high' : ''}`}
            style={{ width: `${Math.min(100, status.percent)}%` }}
          />
          <span className="context-meter-mark" style={{ left: `${status.thresholdPercent}%` }} />
        </div>
        <span className="small muted">
          About {status.percent}% full (≈{status.usedTokens.toLocaleString()} of {status.budgetTokens.toLocaleString()}{' '}
          tokens). Automatic refresh at {status.thresholdPercent}%.{contextSplit(status)}
        </span>
      </div>

      {!status.summary && (
        <p className="muted">
          There is no summary yet: the AI is reading this chat from the start. When the context gets full, older
          messages are summed up here and your newest messages are still sent word for word. Your chat itself is never
          shortened.
        </p>
      )}

      {shown && (
        <>
          <div className="story-meta small muted">
            <span className={`pill${inUse ? '' : ' subtle'}`}>{inUse ? 'In use' : 'Older version'}</span>{' '}
            {KIND_LABEL[shown.kind]} · {new Date(shown.createdAt).toLocaleString()} · stands in for the first{' '}
            {shown.coveredMessages} message{shown.coveredMessages === 1 ? '' : 's'}
            {inUse && ` · the AI also gets the ${status.messagesSent} newer message${status.messagesSent === 1 ? '' : 's'} in full`}
          </div>
          {editing !== null ? (
            <textarea
              className="input textarea story-editor"
              autoFocus
              value={editing}
              onChange={(e) => setEditing(e.target.value)}
            />
          ) : (
            <pre className="story-text">{shown.summary}</pre>
          )}
          {inUse && editing === null && (
            <div className="story-actions">
              <button className="button small" onClick={() => setEditing(shown.summary)} disabled={busy || status.running}>
                <Pencil size={13} /> Edit
              </button>
              {shown.pendingProposals > 0 && (
                <span className="small muted">
                  {shown.pendingProposals} memory suggestion{shown.pendingProposals === 1 ? ' was' : 's were'} waiting in
                  Memory review when this was written. The AI sees them as memories once you approve them.
                </span>
              )}
            </div>
          )}
        </>
      )}

      {versions.length > 1 && (
        <details className="story-versions">
          <summary className="small">All versions ({versions.length})</summary>
          <ul>
            {versions.map((v) => (
              <li key={v.id}>
                <button className={`link-button${shown?.id === v.id ? ' active' : ''}`} onClick={() => setShown(v)}>
                  {new Date(v.createdAt).toLocaleString()} · {KIND_LABEL[v.kind]} · {v.coveredMessages} messages
                  {status.summary?.id === v.id ? ' · in use' : ''}
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">
            Versions are never deleted. One made on another branch (before a reroll or edit) is only used on that
            branch.
          </p>
        </details>
      )}
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
