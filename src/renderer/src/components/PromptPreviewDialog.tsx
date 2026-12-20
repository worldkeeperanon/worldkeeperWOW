import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Copy, RefreshCw } from 'lucide-react'
import type { PromptPreview } from '@shared/types'
import { api, call } from '../api'
import { Modal } from './Modal'

interface PromptPreviewDialogProps {
  conversationId: string
  /** What you have typed but not sent; included as your next message. */
  draft: string
  onClose: () => void
}

/** Colours of the parts in the meter, in order. Uses theme colours where it can. */
const PART_CLASSES = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10']

/**
 * Prompt preview: exactly what the narrator reads for its next reply, how big each
 * part is, and how much of the context is left. Nothing here changes anything.
 */
export function PromptPreviewDialog({ conversationId, draft, onClose }: PromptPreviewDialogProps) {
  const [preview, setPreview] = useState<PromptPreview | null>(null)
  const [exact, setExact] = useState<number | null | 'counting'>('counting')
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [copied, setCopied] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let live = true
    setError(null)
    setExact('counting')
    void call(api.previewPrompt(conversationId, draft))
      .then((p) => live && setPreview(p))
      .catch((e: Error) => live && setError(e.message))
    // The real count comes from KoboldCpp, a moment later (or not at all on other servers).
    void call(api.countPromptTokens(conversationId, draft))
      .then((n) => live && setExact(n))
      .catch(() => live && setExact(null))
    return () => {
      live = false
    }
  }, [conversationId, draft, reload])

  const copy = () => {
    if (!preview) return
    const text = preview.messages.map((m) => `### ${m.role}\n${m.content}`).join('\n\n')
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  const toggle = (i: number) =>
    setOpen((s) => {
      const next = new Set(s)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })

  return (
    <Modal
      title="Prompt preview"
      wide
      onClose={onClose}
      footer={
        <>
          <button className="button" onClick={() => setReload((n) => n + 1)} title="Build the preview again">
            <RefreshCw size={14} /> Refresh
          </button>
          <button className="button" onClick={copy} disabled={!preview}>
            <Copy size={14} /> {copied ? 'Copied' : 'Copy all'}
          </button>
          <span className="spacer" />
          <button className="button primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      {!preview && !error && <p className="muted">Building the prompt…</p>}
      {preview && (
        <div className="prompt-preview">
          <p className="muted small">
            This is what the narrator reads for its next reply
            {preview.includesDraft ? ', with the message you are typing as your next turn' : ''}. Nothing here is sent or changed.
          </p>

          <TokenMeter preview={preview} exact={exact} />

          <div className="pp-facts small">
            <span>
              <b>{preview.historySent}</b> chat message{preview.historySent === 1 ? '' : 's'} sent in full
            </span>
            {preview.summarised > 0 && (
              <span>
                <b>{preview.summarised}</b> older ones summed up in Story so far
              </span>
            )}
            {preview.historyDropped > 0 && (
              <span className="pp-warn">
                <b>{preview.historyDropped}</b> left out because the context is full
              </span>
            )}
            {preview.memoriesIncluded + preview.memoriesDropped > 0 && (
              <span>
                <b>{preview.memoriesIncluded}</b> memor{preview.memoriesIncluded === 1 ? 'y' : 'ies'} included
                {preview.memoriesDropped > 0 ? `, ${preview.memoriesDropped} left out for room` : ''}
              </span>
            )}
          </div>

          <h3 className="pp-heading">What it reads, in order</h3>
          <div className="pp-messages">
            {preview.messages.map((m, i) => {
              const expanded = open.has(i)
              const first = m.content.split('\n').find((l) => l.trim()) ?? ''
              return (
                <div key={i} className={`pp-message ${m.role}`}>
                  <button className="pp-message-head" onClick={() => toggle(i)} aria-expanded={expanded}>
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <span className="pp-role">{roleName(m.role, i)}</span>
                    {!expanded && <span className="pp-first muted small">{first.slice(0, 120)}</span>}
                    <span className="pp-tokens small muted">≈ {m.tokens.toLocaleString()} tokens</span>
                  </button>
                  {expanded && <pre className="pp-content">{m.content}</pre>}
                </div>
              )
            })}
          </div>
          <p className="hint">
            Sizes marked ≈ are estimates (about 3.5 letters per token). Your model counts a little differently, and its chat
            template adds a few tokens per message.
          </p>
        </div>
      )}
    </Modal>
  )
}

function roleName(role: 'system' | 'user' | 'assistant', index: number): string {
  if (role === 'system') return index === 0 ? 'Instructions (system)' : 'Note (system)'
  if (role === 'user') return 'You'
  return 'Narrator'
}

/** A bar of the whole context: each part of the prompt, then the room kept for the reply. */
function TokenMeter({ preview, exact }: { preview: PromptPreview; exact: number | null | 'counting' }) {
  const total = Math.max(1, preview.contextTokens)
  const segments = [
    ...preview.parts.map((p, i) => ({ label: p.label, tokens: p.tokens, cls: PART_CLASSES[i % PART_CLASSES.length] })),
    { label: 'Chat messages', tokens: preview.historyTokens, cls: 'chat' }
  ].filter((s) => s.tokens > 0)
  const room = preview.replyTokens + preview.safetyMarginTokens
  const free = Math.max(0, preview.contextTokens - preview.totalTokens - room)
  const over = preview.totalTokens + room > preview.contextTokens
  return (
    <div className="pp-meter-wrap">
      <div className="pp-meter-numbers">
        <span className="pp-meter-big">≈ {preview.totalTokens.toLocaleString()}</span>
        <span className="muted"> of {preview.contextTokens.toLocaleString()} tokens</span>
        <span className="muted small pp-exact">
          {exact === 'counting'
            ? 'asking KoboldCpp for the exact count…'
            : exact !== null
              ? `KoboldCpp counts ${exact.toLocaleString()} tokens`
              : ''}
        </span>
      </div>
      <div className={`pp-meter${over ? ' over' : ''}`} role="img" aria-label="How the context is used">
        {segments.map((s) => (
          <span key={s.label} className={`pp-seg ${s.cls}`} style={{ width: `${(s.tokens / total) * 100}%` }} title={`${s.label}: ≈ ${s.tokens.toLocaleString()} tokens`} />
        ))}
        <span className="pp-seg free" style={{ width: `${(free / total) * 100}%` }} title={`Free: ≈ ${free.toLocaleString()} tokens`} />
        <span className="pp-seg reply" style={{ width: `${(Math.min(room, total) / total) * 100}%` }} title={`Kept for the reply: ${room.toLocaleString()} tokens`} />
      </div>
      <div className="pp-legend small">
        {segments.map((s) => (
          <span key={s.label}>
            <i className={`pp-dot ${s.cls}`} /> {s.label} <span className="muted">{s.tokens.toLocaleString()}</span>
          </span>
        ))}
        <span>
          <i className="pp-dot free" /> Free <span className="muted">{free.toLocaleString()}</span>
        </span>
        <span title={`Reply length ${preview.replyTokens} + safety margin ${preview.safetyMarginTokens} (Settings)`}>
          <i className="pp-dot reply" /> Kept for the reply <span className="muted">{room.toLocaleString()}</span>
        </span>
      </div>
    </div>
  )
}
