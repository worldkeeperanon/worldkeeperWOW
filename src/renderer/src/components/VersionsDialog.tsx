import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import type { VersionView } from '@shared/types'
import { api, call } from '../api'
import { Modal } from './Modal'
import { NarratedText, RoleplayText } from './RoleplayText'
import { formatRelative } from '../format'

interface Props {
  conversationId: string
  messageId: string
  narrated: boolean
  busy: boolean
  onPick: (id: string) => void
  onClose: () => void
}

/** Every version of a message side by side, to pick the best one. Nothing is deleted. */
export function VersionsDialog({ conversationId, messageId, narrated, busy, onPick, onClose }: Props) {
  const [versions, setVersions] = useState<VersionView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void call(api.listVersions(conversationId, messageId))
      .then(setVersions)
      .catch((e: Error) => setError(e.message))
  }, [conversationId, messageId])

  return (
    <Modal
      title={versions ? `All ${versions.length} versions` : 'Versions'}
      wide
      onClose={onClose}
      footer={
        <>
          <span className="small muted versions-note">Picking one only changes which version you see. The others stay.</span>
          <button className="button" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      {!versions && !error && <span className="typing"><i /><i /><i /></span>}
      {versions && (
        <div className={`versions-grid count-${Math.min(versions.length, 3)}`}>
          {versions.map((v) => {
            const current = v.id === messageId
            return (
              <div key={v.id} className={`version-card${current ? ' current' : ''}`}>
                <div className="version-head">
                  <strong>Version {v.index}</strong>
                  <span className="small muted">{formatRelative(v.createdAt)}</span>
                  {v.generation?.continued && <span className="pill subtle">continued</span>}
                  {v.generation?.edited && <span className="pill subtle">edited</span>}
                  {v.hasReplies && <span className="pill subtle" title="The story already goes on after this version">has replies</span>}
                </div>
                <div className="version-text">{narrated ? <NarratedText text={v.content} /> : <RoleplayText text={v.content} />}</div>
                <button
                  className={`button small${current ? '' : ' primary'}`}
                  disabled={current || busy}
                  onClick={() => onPick(v.id)}
                >
                  {current ? (
                    <>
                      <Check size={13} /> Showing now
                    </>
                  ) : (
                    'Use this version'
                  )}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </Modal>
  )
}
