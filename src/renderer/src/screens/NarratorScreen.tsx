import { useEffect, useState } from 'react'
import { Check, FileUp, Save, Sparkles, Square } from 'lucide-react'
import type { ImportPreview, NarratorProfile, WorldLoreField } from '@shared/types'
import { NARRATOR_TEXT_MAX } from '@shared/validation'
import {
  CUSTOM_PRESET_ID,
  MAX_GENRES,
  NARRATOR_GENRES,
  NARRATOR_PRESETS,
  findGenres,
  findPreset,
  narrationStyleText
} from '@shared/narratorPresets'
import { api, call } from '../api'
import type { Notify } from '../components/Toasts'
import { ImportDialog } from '../components/ImportDialog'
import '../styles/narrator.css'

type Tab = 'style' | 'world' | 'opening'

/** The World & lore boxes: what each is for, and an example. */
const WORLD_FIELDS: Array<{ key: WorldLoreField; label: string; help: string; placeholder: string; rows: number }> = [
  {
    key: 'premise',
    label: 'Overview',
    help: 'The big picture in a few sentences.',
    placeholder:
      'e.g. A rainy harbour city where old sea spirits still answer to whoever remembers their names. Lamplighters keep the spirits calm, and the spirits keep the city’s secrets…',
    rows: 4
  },
  {
    key: 'setting',
    label: 'Setting',
    help: 'Where and when: era, important places, what everyday life looks like.',
    placeholder: 'e.g. The harbour city of Greywater. Key places: the lamplighters’ hall, the night market, the drowned old town…',
    rows: 4
  },
  {
    key: 'tone',
    label: 'Tone & themes',
    help: 'The mood of this world and what its stories are about.',
    placeholder: 'e.g. Dark action with warm friendships and dry humour. Themes: death, duty, growing up too fast.',
    rows: 3
  },
  {
    key: 'rules',
    label: 'Rules & powers',
    help: 'How magic, powers, technology or society work, their limits and costs.',
    placeholder:
      'e.g. Cursed energy comes from negative emotions. Sorcerers use it through innate techniques; overusing it exhausts them. Curses cannot be seen by ordinary people…',
    rows: 4
  },
  {
    key: 'lore',
    label: 'Key lore & history',
    help: 'History, legends, famous people and groups that everyone here knows about.',
    placeholder: 'e.g. A hundred years ago the Great Flood… The three old merchant houses… The council that rules the lamplighters…',
    rows: 5
  }
]

/**
 * The narrator of this universe: how it tells the story (a ready-made style plus
 * your own notes), what it always knows about the world (World & lore), and how
 * new chats start. Every chat in this universe uses it. Saving keeps the old
 * version in the history.
 */
export function NarratorScreen({ notify }: { notify: Notify }) {
  const [saved, setSaved] = useState<NarratorProfile | null>(null)
  const [form, setForm] = useState<NarratorProfile | null>(null)
  const [memoryCount, setMemoryCount] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [drafting, setDrafting] = useState(false)
  const [drafted, setDrafted] = useState<WorldLoreField[]>([])
  const [importing, setImporting] = useState<ImportPreview | null>(null)
  const [tab, setTab] = useState<Tab>('style')

  useEffect(() => {
    void call(api.getNarrator())
      .then((n) => {
        setSaved(n)
        setForm(n)
      })
      .catch((e: Error) => notify(e.message, 'error'))
    void call(api.getWorldMemory())
      .then((w) => setMemoryCount(Object.values(w).reduce((n, list) => n + list.length, 0)))
      .catch(() => setMemoryCount(null))
  }, [notify])

  const chooseFile = async () => {
    try {
      const preview = await call(api.previewImport())
      if (preview) setImporting(preview)
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  if (!form || !saved) return <div className="screen narrow" />
  const changed = JSON.stringify(form) !== JSON.stringify(saved)
  const set = (patch: Partial<NarratorProfile>) => setForm({ ...form, ...patch })
  const preset = findPreset(form.presetId)
  const genreIds = form.genreIds ?? []
  const genres = findGenres(genreIds)
  const toldText = narrationStyleText(form)
  const toggleGenre = (id: string) =>
    set({ genreIds: genreIds.includes(id) ? genreIds.filter((g) => g !== id) : [...genreIds, id].slice(0, MAX_GENRES) })
  const worldFilled = WORLD_FIELDS.filter((f) => form[f.key].trim()).length

  const save = async () => {
    setBusy(true)
    try {
      const next = await call(api.saveNarrator(form))
      setSaved(next)
      setForm(next)
      setDrafted([])
      notify('Narrator saved. Every chat in this universe uses it from the next reply.')
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const draftWithAi = async () => {
    setDrafting(true)
    try {
      const draft = await call(api.draftWorldLore(form))
      if (!draft) return
      const keys = Object.keys(draft) as WorldLoreField[]
      setForm((f) => (f ? { ...f, ...draft } : f))
      setDrafted(keys)
      notify(
        `The AI wrote ${keys.length} part${keys.length === 1 ? '' : 's'}. Read them, change anything you like, then press Save narrator.`
      )
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setDrafting(false)
    }
  }

  const allFilled = worldFilled === WORLD_FIELDS.length

  return (
    <div className="screen narrow narrator-screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">Storytelling</p>
          <h1>Narrator</h1>
          <p className="muted">
            The narrator is the voice of this world. It describes what happens and speaks for every character, and never
            for you. It's ready to go: pick a style you like and tell it about the world.
          </p>
        </div>
        <div className="screen-header-actions">
          <button className="button" onClick={chooseFile} title="Read a character card (PNG or JSON) or a lorebook (JSON)">
            <FileUp size={14} /> Import card or lorebook
          </button>
        </div>
      </header>
      {importing && (
        <ImportDialog
          preview={importing}
          onCancel={() => setImporting(null)}
          onImport={async ({ cardUse, entries, draft, replacesImportId }) => {
            const result = await call(
              api.confirmImport({ token: importing.token, cardUse, entries, ...(replacesImportId ? { replacesImportId } : {}) })
            )
            setImporting(null)
            const join = (old: string, add?: string) => (add ? [old.trim(), add.trim()].filter(Boolean).join('\n\n') : old)
            const filled = Object.keys(draft).length > 0
            if (filled) {
              setForm({
                ...form,
                premise: join(form.premise, draft.premise),
                style: join(form.style, draft.style),
                defaultOpening: join(form.defaultOpening, draft.defaultOpening)
              })
              if (draft.premise) setTab('world')
            }
            notify(
              [
                result.suggestions > 0 &&
                  `${result.suggestions} suggestion${result.suggestions === 1 ? '' : 's'} added to Memory review.`,
                !!result.removed &&
                  `${result.removed} old lore, relationship, event and fact memor${result.removed === 1 ? 'y' : 'ies'} from the earlier file moved to Removed in World memory.`,
                filled && 'The narrator text is filled in: check it and press Save narrator.'
              ]
                .filter(Boolean)
                .join(' ') || 'Nothing was imported.'
            )
          }}
        />
      )}

      <nav className="tabs narrator-tabs">
        <button className={`tab ${tab === 'style' ? 'active' : ''}`} onClick={() => setTab('style')}>
          Style{' '}
          <span className="tab-count">
            {preset.name}
            {genres.length > 0 && ` + ${genres.length === 1 ? genres[0].name : `${genres.length} genres`}`}
          </span>
        </button>
        <button className={`tab ${tab === 'world' ? 'active' : ''}`} onClick={() => setTab('world')}>
          World & lore <span className="tab-count">{worldFilled}/{WORLD_FIELDS.length}</span>
        </button>
        <button className={`tab ${tab === 'opening' ? 'active' : ''}`} onClick={() => setTab('opening')}>
          Opening & memory
        </button>
      </nav>

      {tab === 'style' && (
        <section className="panel narrator-form">
          <h2 className="panel-title">Writing style</h2>
          <p className="muted small">How the story is written. Pick one; you can switch at any time and your chats keep going.</p>
          <div className="preset-grid" role="radiogroup" aria-label="Writing style">
            {NARRATOR_PRESETS.map((p) => {
              const active = p.id === form.presetId
              return (
                <button
                  key={p.id}
                  role="radio"
                  aria-checked={active}
                  className={`preset-card ${active ? 'active' : ''} ${p.id === CUSTOM_PRESET_ID ? 'custom' : ''}`}
                  onClick={() => set({ presetId: p.id })}
                >
                  <span className="preset-name">
                    {p.name}
                    {active && <Check size={14} className="preset-check" />}
                  </span>
                  <span className="preset-blurb">{p.blurb}</span>
                </button>
              )
            })}
          </div>

          <div className="genre-head">
            <h2 className="panel-title">Genre &amp; mood</h2>
            <span className="muted small">
              {genres.length}/{MAX_GENRES} picked
            </span>
          </div>
          <p className="muted small">
            What kind of story it is. Optional: pick up to {MAX_GENRES} and they mix, like Slow-burn romance + Comedy.
          </p>
          <div className="genre-grid" role="group" aria-label="Genre and mood">
            {NARRATOR_GENRES.map((g) => {
              const active = genreIds.includes(g.id)
              const full = !active && genreIds.length >= MAX_GENRES
              return (
                <button
                  key={g.id}
                  aria-pressed={active}
                  disabled={full}
                  title={full ? `You can pick up to ${MAX_GENRES}. Untick one first.` : g.blurb}
                  className={`preset-card genre-card ${active ? 'active' : ''}`}
                  onClick={() => toggleGenre(g.id)}
                >
                  <span className="preset-name">
                    {g.name}
                    {active && <Check size={14} className="preset-check" />}
                  </span>
                  <span className="preset-blurb">{g.blurb}</span>
                </button>
              )
            })}
          </div>

          {toldText && (
            <details className="preset-details">
              <summary>What the narrator is told</summary>
              <p>{toldText}</p>
            </details>
          )}
          <label className="field preset-notes">
            <span className="field-label">Your own notes {preset.instructions || genres.length ? '(optional)' : ''}</span>
            <textarea
              className="input textarea"
              rows={4}
              maxLength={NARRATOR_TEXT_MAX}
              value={form.style}
              onChange={(e) => set({ style: e.target.value })}
              placeholder={
                preset.instructions || genres.length
                  ? 'Anything to add or change, e.g. "Keep replies under 300 words", "Write in present tense", "More banter between side characters". Your notes win over the style and genres.'
                  : 'Describe how the narrator should write: tone, length, point of view, how much dialogue…'
              }
            />
            <span className="hint">
              You don't need to explain the (Narrator) / (Character) format; Worldkeeper always asks for it.
            </span>
          </label>
        </section>
      )}

      {tab === 'world' && (
        <section className="panel narrator-form">
          <div className="world-lore-head">
            <div>
              <h2 className="panel-title">What the narrator always knows</h2>
              <p className="muted small">
                Read in full before every reply, so the narrator never forgets the basics. Fill in what you like; empty
                boxes are skipped.
              </p>
            </div>
            {drafting ? (
              <button className="button" onClick={() => void call(api.stopWorldLoreDraft())}>
                <Square size={13} /> Stop
              </button>
            ) : (
              <button
                className="button primary"
                onClick={draftWithAi}
                title={
                  allFilled
                    ? 'Every box has text: the AI will write a new version of all of them for you to compare.'
                    : 'The AI writes the empty boxes from the universe name, its description and saved memories.'
                }
              >
                <Sparkles size={14} /> {allFilled ? 'Rewrite with AI' : 'Fill in with AI'}
              </button>
            )}
          </div>
          {drafting && (
            <p className="world-lore-status" role="status">
              <span className="spinner" /> The AI is writing about this world… this can take a minute with a local model.
            </p>
          )}
          {WORLD_FIELDS.map((f) => (
            <label key={f.key} className={`field ${drafted.includes(f.key) ? 'ai-drafted' : ''}`}>
              <span className="field-label">
                {f.label}
                {drafted.includes(f.key) && <span className="ai-badge">Written by AI, not saved yet</span>}
              </span>
              <span className="field-help">{f.help}</span>
              <textarea
                className="input textarea"
                rows={f.rows}
                maxLength={NARRATOR_TEXT_MAX}
                value={form[f.key]}
                disabled={drafting}
                onChange={(e) => set({ [f.key]: e.target.value } as Partial<NarratorProfile>)}
                placeholder={f.placeholder}
              />
            </label>
          ))}
          <p className="hint">
            Characters, places and events you approve in Memory review are added on top of this, picked by what's
            happening in the scene.
          </p>
        </section>
      )}

      {tab === 'opening' && (
        <section className="panel narrator-form">
          <label className="field">
            <span className="field-label">Default opening scene</span>
            <textarea
              className="input textarea"
              rows={5}
              maxLength={NARRATOR_TEXT_MAX}
              value={form.defaultOpening}
              onChange={(e) => set({ defaultOpening: e.target.value })}
              placeholder="Optional. Used as the first message of new chats that don't write their own. {{user}} is replaced by your character's name."
            />
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={form.useMemories} onChange={(e) => set({ useMemories: e.target.checked })} />
            Give the narrator this world's saved memories
          </label>
          <p className="hint narrator-memory-note">
            {memoryCount === null
              ? 'Approved facts from World memory are added to what the narrator reads, so it stays consistent.'
              : memoryCount === 0
                ? 'No memories are saved yet. Once you approve some in Memory review, the narrator will know them.'
                : `${memoryCount} saved ${memoryCount === 1 ? 'memory' : 'memories'}. If they don't all fit in the context size, the ones that matter to the current scene go first.`}
          </p>
        </section>
      )}

      <div className={`narrator-savebar ${changed ? 'changed' : ''}`}>
        <span className="muted small">{changed ? 'You have unsaved changes.' : 'All changes saved.'}</span>
        {changed && (
          <button
            className="button"
            onClick={() => {
              setForm(saved)
              setDrafted([])
            }}
            disabled={busy || drafting}
          >
            Undo changes
          </button>
        )}
        <button className="button primary" onClick={save} disabled={busy || drafting || !changed}>
          <Save size={14} /> Save narrator
        </button>
      </div>
    </div>
  )
}
