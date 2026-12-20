import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { ArchiveRestore, ImagePlus, Loader2, Sparkles, Square, Star, Trash2, X } from 'lucide-react'
import {
  addTags,
  BACKGROUND_NEGATIVE,
  BACKGROUND_SIZES,
  DEFAULT_BACKGROUND_STYLE,
  NOVELAI_MODELS,
  isLocalImages,
  type NovelAiAccount,
  type NovelAiJob
} from '@shared/novelai'
import type { AppSettings, BackgroundView, ImageUpload, LocationBackgrounds } from '@shared/types'
import { IMAGE_BATCH_MAX, IMAGE_MAX_BYTES } from '@shared/validation'
import { api, call } from '../api'
import { Modal } from './Modal'
import { AccountLine, CostLine, RunList, type RunState } from './NovelAiDialog'
import type { Notify } from './Toasts'

/**
 * A place's scene backgrounds: wide pictures shown behind the characters in visual
 * novel mode when the story is at this place. Add your own (button or drag and
 * drop) or make them with NovelAI, choose the main one, and delete them (they go to
 * Deleted at the bottom of this window, where they can be restored).
 */
export function BackgroundsDialog({
  locationId,
  name,
  notify,
  onClose,
  onChanged
}: {
  locationId: string
  name: string
  notify: Notify
  onClose: () => void
  onChanged?: () => void
}) {
  const [view, setView] = useState<LocationBackgrounds | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [viewing, setViewing] = useState<BackgroundView | null>(null)
  const [generating, setGenerating] = useState(false)
  const dragDepth = useRef(0)

  useEffect(() => {
    void call(api.getBackgrounds(locationId))
      .then(setView)
      .catch((e: Error) => notify(e.message, 'error'))
  }, [locationId, notify])

  const run = useCallback(
    async (action: () => Promise<LocationBackgrounds | null>, message?: string) => {
      setBusy(true)
      try {
        const next = await action()
        if (next) {
          setView(next)
          if (message) notify(message)
          onChanged?.()
        }
      } catch (e) {
        notify((e as Error).message, 'error')
      } finally {
        setBusy(false)
      }
    },
    [notify, onChanged]
  )

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return
    if (files.length > IMAGE_BATCH_MAX) return notify(`Add at most ${IMAGE_BATCH_MAX} pictures at a time.`, 'error')
    const tooBig = files.find((f) => f.size > IMAGE_MAX_BYTES)
    if (tooBig) return notify(`"${tooBig.name}" is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB.`, 'error')
    await run(async () => {
      const uploads: ImageUpload[] = await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })))
      return call(api.addBackgrounds(locationId, uploads))
    }, files.length === 1 ? 'Background added.' : `${files.length} backgrounds added.`)
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    void addFiles(Array.from(e.dataTransfer.files))
  }

  if (generating)
    return (
      <GenerateBackgroundDialog
        locationId={locationId}
        name={name}
        hasMain={!!view?.mainId}
        notify={notify}
        onClose={() => setGenerating(false)}
        onView={(next) => {
          setView(next)
          onChanged?.()
        }}
      />
    )

  const list = view?.backgrounds ?? []
  const deleted = view?.deleted ?? []

  return (
    <Modal
      title={`Backgrounds for ${name}`}
      wide
      onClose={viewing ? () => setViewing(null) : onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="button" onClick={onClose}>
            Close
          </button>
          <button className="button primary" disabled={busy} onClick={() => run(() => call(api.pickBackgrounds(locationId)), 'Backgrounds added.')}>
            <ImagePlus size={14} /> Add backgrounds
          </button>
        </>
      }
    >
      <p className="muted small gallery-note">
        In visual novel mode, the main background (marked with a star) fills the scene whenever the story names {name}.
        It stays until the story moves to another place. You can also pick a background yourself from the chat.
      </p>
      <div className="gallery-novelai">
        <span className="small muted">Make pictures:</span>
        <button className="button small" disabled={busy} onClick={() => setGenerating(true)} title="Make a background with NovelAI or your local picture program (Settings → Pictures)">
          <Sparkles size={13} /> Generate a background
        </button>
      </div>
      <div
        className={`gallery-drop${dragging ? ' dragging' : ''}`}
        onDragEnter={(e) => {
          e.preventDefault()
          dragDepth.current++
          setDragging(true)
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setDragging(false)
        }}
        onDrop={onDrop}
      >
        {view && list.length === 0 ? (
          <div className="gallery-empty">
            <ImagePlus size={26} />
            <p>Drop pictures here, use Add backgrounds, or generate one.</p>
            <p className="hint">Wide pictures work best (about 16:9, like your screen). The first one becomes the main background.</p>
          </div>
        ) : (
          <div className="gallery-grid bg-grid">
            {list.map((bg) => (
              <BackgroundTile
                key={bg.id}
                background={bg}
                isMain={bg.id === view?.mainId}
                disabled={busy}
                onOpen={() => setViewing(bg)}
                onMain={() => run(() => call(api.setMainBackground(locationId, bg.id)), `Main background for ${name} changed.`)}
                onLabel={(label) => run(() => call(api.setBackgroundLabel(locationId, bg.id, label)))}
                onDelete={() => run(() => call(api.deleteBackground(locationId, bg.id)), 'Moved to Deleted below.')}
              />
            ))}
          </div>
        )}
        {dragging && <div className="gallery-drop-hint">Drop to add</div>}
      </div>

      {deleted.length > 0 && (
        <details className="bg-deleted">
          <summary className="small muted">Deleted ({deleted.length})</summary>
          <div className="gallery-grid bg-grid">
            {deleted.map((bg) => (
              <figure key={bg.id} className="gallery-tile bg-tile deleted">
                <div className="gallery-thumb">
                  <img src={bg.url} alt={bg.fileName} loading="lazy" draggable={false} />
                </div>
                <div className="row bg-deleted-actions">
                  <button className="button small" disabled={busy} onClick={() => run(() => call(api.restoreBackground(locationId, bg.id)), 'Background restored.')}>
                    <ArchiveRestore size={13} /> Restore
                  </button>
                  <button
                    className="button small danger"
                    disabled={busy}
                    onClick={() => run(() => call(api.purgeBackground(locationId, bg.id)), 'Deleted forever.')}
                    title="Removes the picture file. This can't be undone."
                  >
                    <Trash2 size={13} /> Delete forever
                  </button>
                </div>
              </figure>
            ))}
          </div>
        </details>
      )}

      {viewing && (
        <div className="lightbox" onMouseDown={() => setViewing(null)}>
          <img src={viewing.url} alt={viewing.fileName} onMouseDown={(e) => e.stopPropagation()} />
          <div className="lightbox-bar" onMouseDown={(e) => e.stopPropagation()}>
            <span className="small">
              {viewing.fileName}
              {viewing.id === view?.mainId ? ' · Main background' : ''}
              {viewing.label ? ` · ${viewing.label}` : ''}
            </span>
            <button className="icon-button" onClick={() => setViewing(null)} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}

function BackgroundTile({
  background: bg,
  isMain,
  disabled,
  onOpen,
  onMain,
  onLabel,
  onDelete
}: {
  background: BackgroundView
  isMain: boolean
  disabled: boolean
  onOpen: () => void
  onMain: () => void
  onLabel: (label: string) => void
  onDelete: () => void
}) {
  const [label, setLabel] = useState(bg.label)
  useEffect(() => setLabel(bg.label), [bg.label])
  return (
    <figure className={`gallery-tile bg-tile${isMain ? ' is-portrait' : ''}`}>
      <button className="gallery-thumb" onClick={onOpen} title={`${bg.fileName}: click to view`}>
        <img src={bg.url} alt={bg.fileName} loading="lazy" draggable={false} />
      </button>
      {isMain && (
        <span className="gallery-badge">
          <Star size={11} /> Main
        </span>
      )}
      <div className="gallery-tile-actions">
        {!isMain && (
          <button className="icon-button tiny" disabled={disabled} onClick={onMain} title="Use as the main background">
            <Star size={13} />
          </button>
        )}
        <button className="icon-button tiny danger-hover" disabled={disabled} onClick={onDelete} title="Delete">
          <Trash2 size={13} />
        </button>
      </div>
      <input
        className={`gallery-expression${bg.label ? ' tagged' : ''}`}
        value={label}
        placeholder="Note (e.g. night)…"
        maxLength={40}
        disabled={disabled}
        aria-label={`Note for ${bg.fileName}`}
        title="An optional note, shown when you pick a background in a chat"
        onChange={(e) => setLabel(e.target.value)}
        onBlur={() => (label.trim() !== bg.label ? onLabel(label) : setLabel(bg.label))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            setLabel(bg.label)
          }
        }}
      />
    </figure>
  )
}

// ---------------------------------------------------------------- NovelAI

/** Seconds to wait between two pictures, to be kind to NovelAI's servers. */
const PAUSE_MS = 2500

function GenerateBackgroundDialog({
  locationId,
  name,
  hasMain,
  notify,
  onClose,
  onView
}: {
  locationId: string
  name: string
  hasMain: boolean
  notify: Notify
  onClose: () => void
  onView: (view: LocationBackgrounds) => void
}) {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [account, setAccount] = useState<NovelAiAccount | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [style, setStyle] = useState(DEFAULT_BACKGROUND_STYLE)
  const [quality, setQuality] = useState('')
  const [negative, setNegative] = useState('')
  const [model, setModel] = useState('')
  const [size, setSize] = useState(0)
  const [count, setCount] = useState(1)
  const [label, setLabel] = useState('')
  const [makeMain, setMakeMain] = useState(!hasMain)
  const [writing, setWriting] = useState(false)
  const [more, setMore] = useState(false)
  const [runs, setRuns] = useState<RunState[]>([])
  const [running, setRunning] = useState(false)
  const stopRef = useRef(false)
  const closedRef = useRef(false)

  useEffect(() => {
    void call(api.getSettings()).then((s) => {
      setSettings(s)
      setQuality(s.novelai.qualityTags)
      setNegative(addTags(s.novelai.negativePrompt, BACKGROUND_NEGATIVE))
      setModel(s.novelai.model)
    })
    void call(api.novelaiLocationText(locationId))
      .then((t) => {
        setDescription(t.description)
        setTags((cur) => cur || (t.description.length <= 300 ? t.description.replace(/\s+/g, ' ').trim() : ''))
      })
      .catch((e: Error) => notify(e.message, 'error'))
    return () => {
      closedRef.current = true
      stopRef.current = true
    }
  }, [locationId, notify])

  const refreshAccount = useCallback(() => {
    void call(api.novelaiAccount())
      .then((a) => {
        setAccount(a)
        setAccountError(null)
      })
      .catch((e: Error) => setAccountError(e.message))
  }, [])
  const localPictures = isLocalImages(settings?.novelai)
  useEffect(() => {
    if (settings?.novelai.hasToken && !localPictures) refreshAccount()
  }, [settings?.novelai.hasToken, localPictures, refreshAccount])

  const writeTags = async () => {
    setWriting(true)
    try {
      const written = await call(api.novelaiWriteBackgroundTags(locationId))
      if (written) setTags(written)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setWriting(false)
    }
  }

  const stop = () => {
    stopRef.current = true
    void call(api.novelaiStop()).catch(() => {})
  }

  const title = `Generate a background of ${name}`
  if (!settings) return <Modal title={title} wide onClose={onClose} footer={null}><p className="muted">Loading…</p></Modal>

  const n = settings.novelai
  const noToken = !localPictures && !n.hasToken
  const opus = account ? account.tier === 3 && account.active : null
  const { width, height } = BACKGROUND_SIZES[size]
  const prompt = [tags, style, quality].map((t) => t.trim()).filter(Boolean).reduce((a, b) => addTags(a, b), '')

  const generate = async () => {
    const job: NovelAiJob = {
      model,
      prompt,
      negativePrompt: negative,
      characters: [],
      useCoords: false,
      width,
      height,
      steps: n.steps,
      scale: n.scale,
      cfgRescale: 0,
      sampler: n.sampler,
      noiseSchedule: 'karras',
      seed: null,
      reference: null
    }
    stopRef.current = false
    setRunning(true)
    setRuns(Array.from({ length: count }, (_, i) => ({ label: count === 1 ? 'Background' : `Background ${i + 1}`, status: 'waiting' })))
    let made = 0
    for (let i = 0; i < count; i++) {
      if (stopRef.current) break
      if (i > 0) await new Promise((r) => setTimeout(r, PAUSE_MS))
      if (stopRef.current) break
      setRuns((rs) => rs.map((r, k) => (k === i ? { ...r, status: 'making' } : r)))
      try {
        const result = await call(api.novelaiGenerateBackground(locationId, job, { label, setMain: makeMain && i === 0 }))
        made++
        const url = result.view.backgrounds.find((b) => b.id === result.backgroundId)?.url
        setRuns((rs) => rs.map((r, k) => (k === i ? { ...r, status: 'done', url } : r)))
        onView(result.view)
      } catch (error) {
        const message = (error as Error).message
        setRuns((rs) => rs.map((r, k) => (k === i ? { ...r, status: 'failed', error: message } : r)))
        if (!closedRef.current) notify(message, 'error')
        break
      }
    }
    if (!closedRef.current) {
      setRunning(false)
      if (made > 0) notify(made === 1 ? `1 background added to ${name}.` : `${made} backgrounds added to ${name}.`)
      refreshAccount()
    }
  }

  return (
    <Modal
      title={title}
      wide
      onClose={running ? () => {} : onClose}
      footer={
        <>
          <AccountLine account={account} error={accountError} local={localPictures} />
          <span className="spacer" />
          {running ? (
            <button className="button danger" onClick={stop}>
              <Square size={13} /> Stop
            </button>
          ) : (
            <button className="button" onClick={onClose}>
              Back to backgrounds
            </button>
          )}
        </>
      }
    >
      {noToken && (
        <div className="callout warn">
          Add your NovelAI token in <b>Settings → Pictures</b> first, or choose to make pictures on this PC there. You can still look around here.
        </div>
      )}
      <div className="novelai-form">
        <details className="novelai-description">
          <summary className="small muted">{name}'s description {description ? '' : '(empty)'}</summary>
          <p className="small">{description || 'Nothing written yet. Add a summary in World memory, or write the tags yourself.'}</p>
        </details>
        <div className="field">
          <span className="field-label row-between">
            <label htmlFor="bg-tags">What the place looks like (tags)</label>
            <button className="button small" onClick={writeTags} disabled={writing || running || !description.trim()} title="Ask your chat AI to turn the description into NovelAI tags">
              {writing ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} {writing ? 'Writing…' : 'Write tags with AI'}
            </button>
          </span>
          <textarea
            id="bg-tags"
            className="input"
            rows={3}
            value={tags}
            placeholder="indoors, tavern, wooden tables, lanterns, night, warm lighting, ..."
            onChange={(e) => setTags(e.target.value)}
          />
          <span className="hint">Picture models work best with short comma-separated tags. Edit them freely before generating.</span>
        </div>
        <div className="field-grid">
          <label className="field">
            <span className="field-label">Style</span>
            <input className="input" value={style} onChange={(e) => setStyle(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Size</span>
            <select className="input" value={size} onChange={(e) => setSize(Number(e.target.value))}>
              {BACKGROUND_SIZES.map((s, i) => (
                <option key={s.label} value={i}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button className="link-button small" onClick={() => setMore(!more)}>
          {more ? 'Fewer settings' : 'More settings'}
        </button>
        {more && (
          <div className="novelai-more">
            <label className="field">
              <span className="field-label">Quality tags</span>
              <input className="input" value={quality} onChange={(e) => setQuality(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Undesired content</span>
              <textarea className="input" rows={2} value={negative} onChange={(e) => setNegative(e.target.value)} />
            </label>
            {!localPictures && (
              <label className="field">
                <span className="field-label">Model</span>
                <select className="input" value={model} onChange={(e) => setModel(e.target.value)}>
                  {NOVELAI_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="hint">Steps and sampler{localPictures ? ' (and the picture model)' : ''} come from Settings → Pictures ({n.steps} steps).</p>
          </div>
        )}
        <div className="row novelai-options">
          <label className="field novelai-count">
            <span className="field-label">Pictures</span>
            <select className="input" value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {[1, 2, 3, 4].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="field bg-label-field">
            <span className="field-label">Note (optional)</span>
            <input className="input" value={label} maxLength={40} placeholder="e.g. night" onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={makeMain} onChange={(e) => setMakeMain(e.target.checked)} />
            Use the {count === 1 ? 'new picture' : 'first new picture'} as the main background
          </label>
        </div>
        <CostLine count={count} job={{ width, height, steps: n.steps, reference: false }} opus={opus} local={localPictures} />
        <div className="novelai-go">
          <button className="button primary" disabled={noToken || running || !tags.trim()} onClick={() => void generate()}>
            <Sparkles size={14} /> {count === 1 ? 'Generate' : `Generate ${count} backgrounds`}
          </button>
        </div>
      </div>
      {runs.length > 0 && (
        <div className="bg-runs">
          <RunList runs={runs} />
        </div>
      )}
    </Modal>
  )
}
