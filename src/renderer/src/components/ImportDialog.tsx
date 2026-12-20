import { useMemo, useState } from 'react'
import type { ImportEntryKind, ImportPreview, NarratorProfile } from '@shared/types'
import { Modal } from './Modal'

const KIND_LABELS: Record<ImportEntryKind, string> = {
  lore: 'Lore',
  character: 'Character',
  location: 'Place',
  faction: 'Group',
  relationship: 'Relationship',
  event: 'Event',
  world_state: 'World state',
  knowledge: 'Character knowledge',
  skip: "Don't import"
}

/** The narrator text an import adds. Applied to the form on screen; you still press Save. */
export type NarratorDraft = Partial<Pick<NarratorProfile, 'premise' | 'style' | 'defaultOpening'>>

/**
 * Shows what is in a card or lorebook before anything is saved. You choose what the
 * card is, and what each lorebook entry should become. Entries become suggestions
 * in Memory review; the card's text can fill in the narrator.
 */
export function ImportDialog({
  preview,
  onCancel,
  onImport
}: {
  preview: ImportPreview
  onCancel: () => void
  onImport: (choice: {
    cardUse: 'world' | 'character' | 'skip'
    entries: Array<{ index: number; kind: ImportEntryKind }>
    draft: NarratorDraft
    replacesImportId?: string
  }) => Promise<void>
}) {
  const card = preview.card
  const [cardUse, setCardUse] = useState<'world' | 'character' | 'skip'>(card ? preview.suggestedCardUse : 'skip')
  const [useParts, setUseParts] = useState({ premise: true, personality: true, systemPrompt: false, opening: true })
  const [kinds, setKinds] = useState<ImportEntryKind[]>(() =>
    preview.entries.map((e) => (e.enabled ? e.suggestedKind : 'skip'))
  )
  // A new version of a file imported before: suggested when the file name matches.
  const [replaces, setReplaces] = useState<string>(
    () => preview.earlierImports.find((i) => sameFile(i.fileName, preview.fileName))?.id ?? ''
  )
  const replaced = preview.earlierImports.find((i) => i.id === replaces) ?? null
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const draft = useMemo<NarratorDraft>(() => {
    if (!card || cardUse !== 'world') return {}
    // In a world card, {{char}} is the narrator itself.
    const n = (t: string) =>
      t.replace(/(^|[.!?]\s+|\n\s*)\{\{char\}\}/gi, '$1The narrator').replace(/\{\{char\}\}/gi, 'the narrator')
    const premise = useParts.premise ? [card.description, card.scenario].filter(Boolean).join('\n\n') : ''
    const style = [useParts.personality && card.personality, useParts.systemPrompt && card.systemPrompt].filter(Boolean).join('\n\n')
    return {
      ...(premise ? { premise: n(premise) } : {}),
      ...(style ? { style: n(style) } : {}),
      ...(useParts.opening && card.firstMessage ? { defaultOpening: n(card.firstMessage) } : {})
    }
  }, [card, cardUse, useParts])

  const suggestionCount = kinds.filter((k) => k !== 'skip').length + (card && cardUse === 'character' ? 1 : 0)
  const fillsNarrator = Object.keys(draft).length > 0

  const submit = async () => {
    setBusy(true)
    try {
      await onImport({
        cardUse,
        entries: kinds.map((kind, index) => ({ index, kind })),
        draft,
        ...(replaced ? { replacesImportId: replaced.id } : {})
      })
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Import ${preview.format}`}
      wide
      onClose={onCancel}
      footer={
        <>
          <span className="hint import-summary">
            {[
              suggestionCount > 0 && `${suggestionCount} suggestion${suggestionCount === 1 ? '' : 's'} for Memory review`,
              fillsNarrator && 'fills in the narrator'
            ]
              .filter(Boolean)
              .join(' · ') || 'Nothing selected'}
          </span>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button primary" onClick={submit} disabled={busy || (suggestionCount === 0 && !fillsNarrator)}>
            Import
          </button>
        </>
      }
    >
      <p className="muted small">
        <strong>{preview.fileName}</strong>. Nothing is saved yet. Entries go to <strong>Memory review</strong> for you to
        approve, and narrator text is filled into the form for you to check and save.
      </p>

      {preview.earlierImports.length > 0 && (
        <section className="import-section">
          <h3 className="import-heading">Is this a new version of an earlier file?</h3>
          <select className="input" value={replaces} onChange={(e) => setReplaces(e.target.value)}>
            <option value="">No, add it alongside what is already here</option>
            {preview.earlierImports.map((i) => (
              <option key={i.id} value={i.id}>
                Yes, it replaces {i.fileName} (imported {new Date(i.importedAt).toLocaleDateString()}, {i.records} memories)
              </option>
            ))}
          </select>
          {replaced ? (
            <p className="hint">
              Characters, places and groups with the same name keep their record, pictures and backgrounds; approving
              replaces their text with the new one (the old text stays in their History). The old file's lore,
              relationships, events, world state and character knowledge move to <strong>Removed</strong> in World
              memory now, and the new file's versions wait in Memory review. Anything added from your chats stays.
            </p>
          ) : (
            <p className="hint">Entries that match something already here add to it, and the rest are new.</p>
          )}
        </section>
      )}

      {card && (
        <section className="import-section">
          <h3 className="import-heading">The card: {card.name}</h3>
          <div className="segmented">
            {(
              [
                ['world', 'It describes the world or narrator'],
                ['character', 'It is one character in the world'],
                ['skip', 'Ignore the card text']
              ] as const
            ).map(([value, label]) => (
              <label key={value} className={`segment${cardUse === value ? ' active' : ''}`}>
                <input type="radio" name="card-use" checked={cardUse === value} onChange={() => setCardUse(value)} />
                {label}
              </label>
            ))}
          </div>
          {cardUse === 'world' && (
            <div className="import-parts">
              {(card.description || card.scenario) && (
                <PartToggle
                  checked={useParts.premise}
                  onChange={(v) => setUseParts({ ...useParts, premise: v })}
                  label="Description and scenario → World premise"
                  text={[card.description, card.scenario].filter(Boolean).join('\n\n')}
                />
              )}
              {card.personality && (
                <PartToggle
                  checked={useParts.personality}
                  onChange={(v) => setUseParts({ ...useParts, personality: v })}
                  label="Personality → How to narrate"
                  text={card.personality}
                />
              )}
              {card.systemPrompt && (
                <PartToggle
                  checked={useParts.systemPrompt}
                  onChange={(v) => setUseParts({ ...useParts, systemPrompt: v })}
                  label="System prompt → How to narrate"
                  text={card.systemPrompt}
                />
              )}
              {card.firstMessage && (
                <PartToggle
                  checked={useParts.opening}
                  onChange={(v) => setUseParts({ ...useParts, opening: v })}
                  label="First message → Default opening scene"
                  text={card.firstMessage}
                />
              )}
              <p className="hint">Added after anything already in those boxes.</p>
            </div>
          )}
          {cardUse === 'character' && (
            <p className="hint">
              {card.name} will be suggested as a character, with the card's description and personality as the summary.
            </p>
          )}
        </section>
      )}

      {preview.entries.length > 0 && (
        <section className="import-section">
          <div className="import-heading-row">
            <h3 className="import-heading">
              {card ? 'Its lorebook' : 'Entries'} ({preview.entries.length})
            </h3>
            <label className="import-all">
              <span className="muted small">Set all to</span>
              <select
                className="input small"
                value=""
                onChange={(e) => e.target.value && setKinds(kinds.map(() => e.target.value as ImportEntryKind))}
              >
                <option value="">…</option>
                {Object.entries(KIND_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="import-entries">
            {preview.entries.map((entry, i) => (
              <div key={entry.index} className={`import-entry${kinds[i] === 'skip' ? ' skipped' : ''}`}>
                <div className="import-entry-head">
                  <strong>{entry.title}</strong>
                  {!entry.enabled && <span className="pill subtle">off in the original</span>}
                  <select
                    className="input small"
                    value={kinds[i]}
                    onChange={(e) => setKinds(kinds.map((k, j) => (j === i ? (e.target.value as ImportEntryKind) : k)))}
                  >
                    {Object.entries(KIND_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                {entry.keys.length > 0 && <div className="hint">Keywords: {entry.keys.join(', ')}</div>}
                <div className="import-entry-text">{entry.content}</div>
              </div>
            ))}
          </div>
        </section>
      )}
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}

/** "My World (full lorebook).json" and "My World full lorebook (1).json" count as the same file. */
function sameFile(a: string, b: string): boolean {
  const key = (s: string) =>
    s
      .toLowerCase()
      .replace(/\.(json|png)$/, '')
      .replace(/\(\d+\)$/, '')
      .replace(/[^a-z0-9]+/g, '')
  return key(a) === key(b)
}

function PartToggle({
  checked,
  onChange,
  label,
  text
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  text: string
}) {
  return (
    <div className="import-part">
      <label className="checkbox">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
      <div className="import-entry-text">{text}</div>
    </div>
  )
}
