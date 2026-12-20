import { RefreshCw, Signpost, Square, X } from 'lucide-react'
import { RoleplayText } from './RoleplayText'

export interface ChoicesState {
  requestId: string
  /** null while the AI is still thinking of them. */
  list: string[] | null
}

interface Props {
  state: ChoicesState
  /** 'novel' = visual novel choice buttons over the stage; 'classic' = a row above the message box. */
  layout: 'novel' | 'classic'
  onPick: (choice: string, send: boolean) => void
  onAgain: () => void
  onStop: () => void
  onClose: () => void
}

/**
 * VN choices ("What could I do?"): a few things your character could do next, from
 * the AI. Click one to put it in the message box; Shift+click sends it at once.
 * They are only suggestions: nothing is saved.
 */
export function ChoicesPanel({ state, layout, onPick, onAgain, onStop, onClose }: Props) {
  return (
    <div className={`choices choices-${layout}`} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="What could I do?">
      <div className="choices-head">
        <Signpost size={14} />
        <span>What could I do?</span>
        <span className="choices-hint small muted">Click to edit · Shift+click to send · 1–4 keys</span>
        {state.list && (
          <button className="icon-button tiny" onClick={onAgain} title="Other ideas">
            <RefreshCw size={13} />
          </button>
        )}
        <button className="icon-button tiny" onClick={state.list ? onClose : onStop} title={state.list ? 'Close (Esc)' : 'Stop'}>
          {state.list ? <X size={14} /> : <Square size={12} />}
        </button>
      </div>
      {state.list ? (
        <div className="choices-list">
          {state.list.map((choice, i) => (
            <button
              key={i}
              className="choice"
              style={{ animationDelay: `${i * 70}ms` }}
              onClick={(e) => onPick(choice, e.shiftKey)}
              title="Click to put it in the message box, Shift+click to send it"
            >
              <span className="choice-number">{i + 1}</span>
              <span className="choice-text">
                <RoleplayText text={choice} />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="choices-loading">
          <span className="typing"><i /><i /><i /></span>
          <span className="small muted">Thinking of a few ideas…</span>
        </div>
      )}
    </div>
  )
}
