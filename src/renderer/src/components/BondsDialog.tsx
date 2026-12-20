import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, HeartHandshake, Plus, SlidersHorizontal } from 'lucide-react'
import type { BondStepView, BondView, ChatBondsView } from '@shared/types'
import { BOND_MAX, BOND_MIN, BOND_SCALES, describeScore, formatChange, type BondScale } from '@shared/bonds'
import { api, call } from '../api'
import { Modal } from './Modal'
import { Portrait } from './Portrait'

/**
 * The relationship tracker for one chat: how each character feels about you, with
 * the history of every change. Changes come from approved Find memories suggestions,
 * or from you (Adjust).
 */
export function BondsDialog({
  conversationId,
  onClose,
  onError
}: {
  conversationId: string
  onClose: () => void
  onError: (message: string) => void
}) {
  const [view, setView] = useState<ChatBondsView | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  /** The character being adjusted (or added), if any. */
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null)
  const [adding, setAdding] = useState('')

  const load = useCallback(() => {
    void call(api.getChatBonds(conversationId))
      .then(setView)
      .catch((e: Error) => onError(e.message))
  }, [conversationId, onError])
  useEffect(load, [load])

  const user = view?.userName ?? 'you'
  return (
    <Modal
      title="Bonds"
      wide
      onClose={onClose}
      footer={
        <>
          {view && view.otherCharacters.length > 0 && !editing && (
            <div className="bond-add">
              <select className="input" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Character to add a bond for">
                <option value="">Add a bond with…</option>
                {view.otherCharacters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                className="button small"
                disabled={!adding}
                onClick={() => {
                  const c = view.otherCharacters.find((x) => x.id === adding)
                  if (c) setEditing(c)
                  setAdding('')
                }}
              >
                <Plus size={14} /> Add
              </button>
            </div>
          )}
          <button className="button" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {!view ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="bonds-dialog">
          <p className="muted small">
            How the people of this world feel about <strong>{user}</strong> in this chat. The narrator is told this before every
            reply. Each score runs from {BOND_MIN} to +{BOND_MAX}.
          </p>
          {view.pendingSuggestions > 0 && (
            <p className="bond-pending small">
              {view.pendingSuggestions} bond {view.pendingSuggestions === 1 ? 'change is' : 'changes are'} waiting for you in
              Memory review.
            </p>
          )}
          {editing && !view.bonds.some((b) => b.characterId === editing.id) && (
            <div className="bond-card">
              <div className="bond-head">
                <HeartHandshake size={18} className="muted" />
                <div className="bond-name">
                  <strong>{editing.name}</strong>
                  <span className="muted small">New bond</span>
                </div>
              </div>
              <AdjustForm
                bond={null}
                onCancel={() => setEditing(null)}
                onSave={async (values) => {
                  await call(api.adjustBond(conversationId, editing.id, values))
                  setEditing(null)
                  setOpen(editing.id)
                  load()
                }}
              />
            </div>
          )}
          {view.bonds.length === 0 && !editing && (
            <div className="bond-empty">
              <HeartHandshake size={28} />
              <p>No bonds yet.</p>
              <p className="muted small">
                As the story goes on, press <strong>Find memories</strong>: the AI will suggest how characters' feelings about{' '}
                {user} change, for you to approve. You can also add one yourself below.
              </p>
            </div>
          )}
          {view.bonds.map((b) => (
            <BondCard
              key={b.characterId}
              bond={b}
              open={open === b.characterId}
              editing={editing?.id === b.characterId}
              onToggle={() => setOpen(open === b.characterId ? null : b.characterId)}
              onAdjust={() => setEditing({ id: b.characterId, name: b.name })}
              onCancel={() => setEditing(null)}
              onSave={async (values) => {
                await call(api.adjustBond(conversationId, b.characterId, values))
                setEditing(null)
                load()
              }}
            />
          ))}
        </div>
      )}
    </Modal>
  )
}

function BondCard({
  bond,
  open,
  editing,
  onToggle,
  onAdjust,
  onCancel,
  onSave
}: {
  bond: BondView
  open: boolean
  editing: boolean
  onToggle: () => void
  onAdjust: () => void
  onCancel: () => void
  onSave: (values: { trust: number; affection: number; respect: number; feeling: string; why: string }) => Promise<void>
}) {
  const changes = bond.history.length
  return (
    <div className="bond-card">
      <div className="bond-head">
        <Portrait url={bond.portraitUrl} name={bond.name} seed={bond.characterId} className="bond-portrait" />
        <div className="bond-name">
          <strong>{bond.name}</strong>
          {bond.feeling ? <span className="bond-feeling">“{bond.feeling}”</span> : <span className="muted small">No words yet</span>}
        </div>
        {!editing && (
          <button className="button small" onClick={onAdjust} title="Set the scores yourself. The old ones stay in the history.">
            <SlidersHorizontal size={14} /> Adjust
          </button>
        )}
      </div>
      {editing ? (
        <AdjustForm bond={bond} onCancel={onCancel} onSave={onSave} />
      ) : (
        <div className="bond-bars">
          {BOND_SCALES.map((s) => (
            <BondBar key={s.key} scale={s.key} label={s.label} value={bond[s.key]} />
          ))}
        </div>
      )}
      <button className="bond-history-toggle small" onClick={onToggle} aria-expanded={open}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} History · {changes} {changes === 1 ? 'step' : 'steps'}
      </button>
      {open && (
        <ol className="bond-history">
          {bond.history.map((step, i) => (
            <HistoryStep key={step.id} step={step} first={i === bond.history.length - 1} />
          ))}
        </ol>
      )}
    </div>
  )
}

/** A bar from -10 to +10 that fills out from the middle. */
function BondBar({ scale, label, value }: { scale: BondScale; label: string; value: number }) {
  const pct = (Math.abs(value) / BOND_MAX) * 50
  return (
    <div className="bond-bar-row" title={`${label}: ${describeScore(scale, value)} you`}>
      <span className="bond-bar-label small">{label}</span>
      <span className="bond-bar">
        <span className="bond-bar-mid" />
        <span
          className={`bond-bar-fill ${value < 0 ? 'neg' : 'pos'}`}
          style={value < 0 ? { right: '50%', width: `${pct}%` } : { left: '50%', width: `${pct}%` }}
        />
      </span>
      <span className={`bond-bar-value small ${value < 0 ? 'neg' : value > 0 ? 'pos' : ''}`}>
        {value > 0 ? `+${value}` : value}
      </span>
    </div>
  )
}

function HistoryStep({ step, first }: { step: BondStepView; first: boolean }) {
  const moved = BOND_SCALES.filter((s) => step[`${s.key}Change` as const] !== 0)
  return (
    <li className="bond-step">
      <div className="bond-step-head small">
        <span className="muted">{new Date(step.createdAt).toLocaleString()}</span>
        {moved.length === 0 && <span className="bond-chip">{first ? 'Started' : 'Feeling changed'}</span>}
        {moved.map((s) => {
          const n = step[`${s.key}Change` as const]
          return (
            <span key={s.key} className={`bond-chip ${n < 0 ? 'neg' : 'pos'}`}>
              {s.label} {formatChange(n)}
            </span>
          )
        })}
        {step.byYou && <span className="bond-chip by-you">by you</span>}
      </div>
      {step.feeling && <div className="small">Feels: “{step.feeling}”</div>}
      {step.why && <div className="small">{step.why}</div>}
      {step.sources.map((s, i) => (
        <blockquote key={i} className="bond-quote small">
          {s.excerpt}
        </blockquote>
      ))}
    </li>
  )
}

function AdjustForm({
  bond,
  onCancel,
  onSave
}: {
  bond: BondView | null
  onCancel: () => void
  onSave: (values: { trust: number; affection: number; respect: number; feeling: string; why: string }) => Promise<void>
}) {
  const [values, setValues] = useState({
    trust: bond?.trust ?? 0,
    affection: bond?.affection ?? 0,
    respect: bond?.respect ?? 0
  })
  const [feeling, setFeeling] = useState(bond?.feeling ?? '')
  const [why, setWhy] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  return (
    <form
      className="bond-adjust"
      onSubmit={async (e) => {
        e.preventDefault()
        setSaving(true)
        setError(null)
        try {
          await onSave({ ...values, feeling, why })
        } catch (err) {
          setError((err as Error).message)
          setSaving(false)
        }
      }}
    >
      {BOND_SCALES.map((s) => (
        <label key={s.key} className="bond-slider">
          <span className="small">{s.label}</span>
          <input
            type="range"
            min={BOND_MIN}
            max={BOND_MAX}
            step={1}
            value={values[s.key]}
            onChange={(e) => setValues({ ...values, [s.key]: Number(e.target.value) })}
          />
          <span className={`bond-bar-value small ${values[s.key] < 0 ? 'neg' : values[s.key] > 0 ? 'pos' : ''}`}>
            {values[s.key] > 0 ? `+${values[s.key]}` : values[s.key]}
          </span>
          <span className="muted small bond-slider-words">{describeScore(s.key, values[s.key])} you</span>
        </label>
      ))}
      <label className="field">
        <span className="field-label">How they feel, in a few words</span>
        <input className="input" value={feeling} maxLength={200} placeholder="e.g. protective but wary" onChange={(e) => setFeeling(e.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">Why (optional)</span>
        <input className="input" value={why} maxLength={500} placeholder="e.g. after the night at the shrine" onChange={(e) => setWhy(e.target.value)} />
      </label>
      {error && <p className="form-error">{error}</p>}
      <div className="bond-adjust-actions">
        <button type="button" className="button small" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button small primary" disabled={saving}>
          Save
        </button>
      </div>
    </form>
  )
}
