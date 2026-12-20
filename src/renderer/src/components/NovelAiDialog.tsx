import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { Check, FileImage, Loader2, Plus, Sparkles, Square, Wand2, X } from 'lucide-react'
import {
  addTags,
  EXPRESSION_TAGS,
  expressionTags,
  freeOnOpus,
  isLocalImages,
  NOVELAI_MODELS,
  novelAiModel,
  REFERENCE_ANLAS,
  referenceCanvas,
  withExpression,
  EXPRESSION_EMPHASIS,
  type NovelAiAccount,
  type NovelAiImageInfo,
  type NovelAiJob,
  type NovelAiReadResult,
  type NovelAiReference
} from '@shared/novelai'
import { cleanExpressionLabel, EXPRESSION_PRESETS } from '@shared/expressions'
import { cleanOutfitLabel, OUTFIT_PRESETS } from '@shared/outfits'
import type { AppSettings, GalleryView, ImageOwner, ImageView } from '@shared/types'
import { IMAGE_MAX_BYTES } from '@shared/validation'
import { api, call } from '../api'
import { loraBaseName, withLora } from '@shared/lora'
import { Modal } from './Modal'
import type { Notify } from './Toasts'

// Making pictures with NovelAI, from a character's pictures window.
//
//  - 'portrait': write a prompt from the character's description (or let your chat
//    AI write tags), then make one or more pictures.
//  - 'pack': read the settings saved in a NovelAI picture and make it again with
//    different expressions. Each new picture is tagged with its expression.
//
// Pictures are made one at a time, with a short pause in between, so you can watch
// them arrive and stop at any point. Nothing is spent until you press the button.

export type NovelAiMode = 'portrait' | 'pack'

/** Seconds to wait between two pictures of a pack, to be kind to NovelAI's servers. */
const PAUSE_MS = 2500

/** Expressions ticked by default in a new pack. */
const DEFAULT_PACK = ['happy', 'sad', 'angry', 'surprised', 'embarrassed']

interface PackRow {
  label: string
  tags: string
  checked: boolean
}

export type RunState = { label: string; status: 'waiting' | 'making' | 'done' | 'failed'; url?: string; error?: string }

export function NovelAiDialog({
  owner,
  name,
  mode: startMode,
  startImage,
  gallery,
  notify,
  onClose,
  onGallery
}: {
  owner: ImageOwner
  name: string
  mode: NovelAiMode
  /** For a pack: a picture from the gallery to start from. */
  startImage?: ImageView | null
  gallery: GalleryView | null
  notify: Notify
  onClose: () => void
  /** Called with the gallery after each new picture. */
  onGallery: (gallery: GalleryView) => void
}) {
  const [mode, setMode] = useState<NovelAiMode>(startMode)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [account, setAccount] = useState<NovelAiAccount | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [runs, setRuns] = useState<RunState[]>([])
  const [running, setRunning] = useState(false)
  const stopRef = useRef(false)
  const closedRef = useRef(false)

  useEffect(() => {
    void call(api.getSettings()).then(setSettings)
    return () => {
      // Closing the window stops a pack after the current picture.
      closedRef.current = true
      stopRef.current = true
    }
  }, [])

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

  /** Makes the jobs one by one. Stops at the first error (a bad token would fail them all). */
  const runJobs = async (jobs: Array<{ label: string; job: NovelAiJob; setPortrait: boolean; saveLabel: string; saveOutfit?: string }>) => {
    stopRef.current = false
    setRunning(true)
    setRuns(jobs.map((j) => ({ label: j.label, status: 'waiting' })))
    let made = 0
    for (let i = 0; i < jobs.length; i++) {
      if (stopRef.current) break
      if (i > 0) await new Promise((r) => setTimeout(r, PAUSE_MS))
      if (stopRef.current) break
      setRuns((rs) => rs.map((r, n) => (n === i ? { ...r, status: 'making' } : r)))
      try {
        const result = await call(api.novelaiGenerate(owner, jobs[i].job, { label: jobs[i].saveLabel, setPortrait: jobs[i].setPortrait, outfit: jobs[i].saveOutfit ?? '' }))
        made++
        const url = result.gallery.images.find((img) => img.id === result.imageId)?.url
        setRuns((rs) => rs.map((r, n) => (n === i ? { ...r, status: 'done', url } : r)))
        onGallery(result.gallery)
      } catch (error) {
        const message = (error as Error).message
        setRuns((rs) => rs.map((r, n) => (n === i ? { ...r, status: 'failed', error: message } : r)))
        if (!closedRef.current) notify(message, 'error')
        break
      }
    }
    if (!closedRef.current) {
      setRunning(false)
      if (made > 0) notify(made === 1 ? `1 picture added to ${name}'s gallery.` : `${made} pictures added to ${name}'s gallery.`)
      if (!localPictures) refreshAccount()
    }
  }

  const stop = () => {
    stopRef.current = true
    void call(api.novelaiStop()).catch(() => {})
  }

  const title = mode === 'portrait' ? `Generate a picture of ${name}` : `Expression pack for ${name}`

  if (!settings) return <Modal title={title} wide onClose={onClose} footer={null}><p className="muted">Loading…</p></Modal>

  const noToken = !localPictures && !settings.novelai.hasToken
  const opus = account ? account.tier === 3 && account.active : null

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
              Close
            </button>
          )}
        </>
      }
    >
      <div className="segmented novelai-modes" role="tablist">
        <button role="tab" aria-selected={mode === 'portrait'} className={`segment${mode === 'portrait' ? ' active' : ''}`} disabled={running} onClick={() => { setMode('portrait'); setRuns([]) }}>
          <Sparkles size={14} /> New picture
        </button>
        <button role="tab" aria-selected={mode === 'pack'} className={`segment${mode === 'pack' ? ' active' : ''}`} disabled={running} onClick={() => { setMode('pack'); setRuns([]) }}>
          <Wand2 size={14} /> Expression pack
        </button>
      </div>

      {noToken && (
        <div className="callout warn">
          Add your NovelAI token in <b>Settings → Pictures</b> first (or choose to make pictures on this PC there). You can still look around here.
        </div>
      )}

      {mode === 'portrait' ? (
        <PortraitForm opus={opus} owner={owner} name={name} settings={settings} gallery={gallery} running={running} disabled={noToken} notify={notify} onRun={runJobs} />
      ) : (
        <PackForm opus={opus} owner={owner} name={name} settings={settings} gallery={gallery} startImage={startImage ?? null} running={running} disabled={noToken} notify={notify} onRun={runJobs} />
      )}

      {runs.length > 0 && <RunList runs={runs} />}
    </Modal>
  )
}

export function AccountLine({ account, error, local }: { account: NovelAiAccount | null; error: string | null; local?: boolean }) {
  if (local) return <span className="small muted novelai-account">Pictures are made on this PC</span>
  if (error) return <span className="small danger-text novelai-account">{error}</span>
  if (!account) return <span className="small muted novelai-account" />
  return (
    <span className="small muted novelai-account">
      NovelAI: {account.tierName}
      {account.active ? '' : ' (not active)'} · {account.anlas.toLocaleString()} Anlas
    </span>
  )
}

export function RunList({ runs }: { runs: RunState[] }) {
  return (
    <div className="novelai-runs">
      {runs.map((r, i) => (
        <figure key={i} className={`novelai-run ${r.status}`} title={r.error}>
          <div className="novelai-run-thumb">
            {r.url ? (
              <img src={r.url} alt={r.label} />
            ) : r.status === 'making' ? (
              <Loader2 size={20} className="spin" />
            ) : r.status === 'failed' ? (
              <X size={20} />
            ) : null}
          </div>
          <figcaption>
            {r.status === 'done' && <Check size={11} />} {r.label}
          </figcaption>
        </figure>
      ))}
    </div>
  )
}

/** One line saying what a run will cost, from what we know about NovelAI's pricing. */
export function CostLine({
  count,
  job,
  opus,
  references,
  local
}: {
  count: number
  job: Pick<NovelAiJob, 'width' | 'height' | 'steps'> & { reference: boolean }
  opus: boolean | null
  /** How many reference pictures go with each picture, when more than one can (CGs). */
  references?: number
  /** Made by a picture program on this PC: free, so no Anlas talk. */
  local?: boolean
}) {
  if (local)
    return (
      <p className="small novelai-cost ok-text">
        Made on this PC with your own picture program: free. {count === 1 ? 'It' : 'Each picture'} can take a little while.
      </p>
    )
  const free = freeOnOpus(job)
  let text: string
  if (free && opus) text = `${count === 1 ? 'This picture should be' : `All ${count} should be`} free on your Opus plan.`
  else if (free && opus === null) text = `Free on an Opus plan; otherwise ${count === 1 ? 'it uses' : 'each uses'} some Anlas.`
  else if (free) text = `Free on an Opus plan; on your plan ${count === 1 ? 'it uses' : 'each uses'} some Anlas.`
  else {
    const reasons = [
      job.width * job.height > 1024 * 1024 ? 'bigger than 1024 × 1024' : '',
      job.steps > 28 ? 'more than 28 steps' : '',
      job.reference
        ? references && references > 1
          ? `${references} character references (+${references * REFERENCE_ANLAS} Anlas each picture)`
          : `the character reference (+${REFERENCE_ANLAS} Anlas each)`
        : ''
    ].filter(Boolean)
    text = `${count === 1 ? 'This uses' : `Each of the ${count} uses`} Anlas because of ${reasons.join(' and ')}.`
  }
  return <p className={`small novelai-cost${free && opus ? ' ok-text' : ' warn-text'}`}>{text}</p>
}

// ---------------------------------------------------------------- portrait

function PortraitForm({
  opus,
  owner,
  name,
  settings,
  gallery,
  running,
  disabled,
  notify,
  onRun
}: {
  owner: ImageOwner
  name: string
  settings: AppSettings
  gallery: GalleryView | null
  running: boolean
  disabled: boolean
  notify: Notify
  onRun: (jobs: Array<{ label: string; job: NovelAiJob; setPortrait: boolean; saveLabel: string }>) => Promise<void>
  opus: boolean | null
}) {
  const n = settings.novelai
  const local = isLocalImages(n)
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [style, setStyle] = useState(n.styleTags)
  const [quality, setQuality] = useState(n.qualityTags)
  const [negative, setNegative] = useState(n.negativePrompt)
  const [model, setModel] = useState(n.model)
  const [count, setCount] = useState(1)
  const [seed, setSeed] = useState('')
  const [makePortrait, setMakePortrait] = useState(!gallery?.portraitId)
  const [writing, setWriting] = useState(false)
  const [more, setMore] = useState(false)

  useEffect(() => {
    void call(api.novelaiCharacterText(owner))
      .then((t) => {
        setDescription(t.description)
        // A short description works as a prompt as it is; a long one is better turned into tags.
        setTags((cur) => cur || (t.description.length <= 400 ? t.description.replace(/\s+/g, ' ').trim() : ''))
      })
      .catch((e: Error) => notify(e.message, 'error'))
  }, [owner, notify])

  const writeTags = async () => {
    setWriting(true)
    try {
      const written = await call(api.novelaiWriteTags(owner))
      if (written) setTags(written)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setWriting(false)
    }
  }

  const lora = local ? (gallery?.lora ?? null) : null
  const prompt = withLora(
    [tags, style, quality].map((t) => t.trim()).filter(Boolean).reduce((a, b) => addTags(a, b), ''),
    lora
  )
  const seedNumber = seed.trim() ? Number(seed.trim()) : null
  const seedOk = seedNumber === null || (Number.isInteger(seedNumber) && seedNumber >= 0 && seedNumber <= 4_294_967_295)

  const generate = () => {
    const job: NovelAiJob = {
      model,
      prompt,
      negativePrompt: negative,
      characters: [],
      useCoords: false,
      width: n.width,
      height: n.height,
      steps: n.steps,
      scale: n.scale,
      cfgRescale: 0,
      sampler: n.sampler,
      noiseSchedule: 'karras',
      seed: seedNumber,
      reference: null
    }
    void onRun(
      Array.from({ length: count }, (_, i) => ({
        label: count === 1 ? 'Picture' : `Picture ${i + 1}`,
        // One seed for all would make the same picture N times.
        job: { ...job, seed: i === 0 ? seedNumber : null },
        setPortrait: makePortrait && i === 0,
        saveLabel: ''
      }))
    )
  }

  return (
    <div className="novelai-form">
      <details className="novelai-description">
        <summary className="small muted">{name}'s description {description ? '' : '(empty)'}</summary>
        <p className="small">{description || 'Nothing written yet. Add a summary in World memory, or write the tags yourself.'}</p>
      </details>
      <div className="field">
        <span className="field-label row-between">
          <label htmlFor="novelai-tags">Who they are and how they look (tags)</label>
          <button className="button small" onClick={writeTags} disabled={writing || running || !description.trim()} title="Ask your chat AI to turn the description into NovelAI tags">
            {writing ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} {writing ? 'Writing…' : 'Write tags with AI'}
          </button>
        </span>
        <textarea
          id="novelai-tags"
          className="input"
          rows={3}
          value={tags}
          placeholder="1girl, long black hair, red eyes, school uniform, ..."
          onChange={(e) => setTags(e.target.value)}
        />
        <span className="hint">Picture models work best with short comma-separated tags. Edit them freely before generating.</span>
      </div>
      <label className="field">
        <span className="field-label">Style and framing</span>
        <input className="input" value={style} onChange={(e) => setStyle(e.target.value)} />
      </label>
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
          <div className="field-grid">
            {!local && (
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
            <label className="field">
              <span className="field-label">Seed</span>
              <input className={`input${seedOk ? '' : ' input-invalid'}`} value={seed} placeholder="Random" onChange={(e) => setSeed(e.target.value)} />
            </label>
          </div>
          <p className="hint">
            {local ? 'Model, size' : 'Size'}, steps and sampler come from Settings → Pictures ({n.width} × {n.height}, {n.steps} steps).
          </p>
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
        <label className="checkbox">
          <input type="checkbox" checked={makePortrait} onChange={(e) => setMakePortrait(e.target.checked)} />
          Use the {count === 1 ? 'new picture' : 'first new picture'} as {name.split(' ')[0]}'s portrait
        </label>
      </div>
      {lora && (
        <p className="small muted">
          Uses {name.split(' ')[0]}'s LoRA: <b>{loraBaseName(lora.name)}</b> ({lora.strength})
          {lora.trigger ? `, with "${lora.trigger}"` : ''}.
        </p>
      )}
      <CostLine count={count} job={{ width: n.width, height: n.height, steps: n.steps, reference: false }} opus={opus} local={local} />
      <div className="novelai-go">
        <button className="button primary" disabled={disabled || running || !tags.trim() || !seedOk} onClick={generate}>
          <Sparkles size={14} /> {count === 1 ? 'Generate' : `Generate ${count} pictures`}
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- expression pack

/** Fits a picture into the canvas NovelAI wants for a character reference, as a PNG. */
export async function prepareReference(data: Uint8Array, model: string): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(new Blob([data as BlobPart]))
  const target = referenceCanvas(novelAiModel(model).family, bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = target.width
  canvas.height = target.height
  const ctx = canvas.getContext('2d')!
  // Black behind everything: transparent parts become black, and the hidden
  // settings in the transparency channel are dropped, as NovelAI's own site does.
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, target.width, target.height)
  const scale =
    target.mode === 'cover'
      ? Math.max(target.width / bitmap.width, target.height / bitmap.height)
      : Math.min(target.width / bitmap.width, target.height / bitmap.height)
  const w = bitmap.width * scale
  const h = bitmap.height * scale
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, (target.width - w) / 2, (target.height - h) / 2, w, h)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('The reference picture could not be prepared.')
  return new Uint8Array(await blob.arrayBuffer())
}

function PackForm({
  opus,
  owner,
  name,
  settings,
  gallery,
  startImage,
  running,
  disabled,
  notify,
  onRun
}: {
  owner: ImageOwner
  name: string
  settings: AppSettings
  gallery: GalleryView | null
  startImage: ImageView | null
  running: boolean
  disabled: boolean
  notify: Notify
  onRun: (jobs: Array<{ label: string; job: NovelAiJob; setPortrait: boolean; saveLabel: string; saveOutfit?: string }>) => Promise<void>
  opus: boolean | null
}) {
  const local = isLocalImages(settings.novelai)
  const [outfit, setOutfit] = useState('')
  const [source, setSource] = useState<NovelAiReadResult | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [info, setInfo] = useState<NovelAiImageInfo | null>(null)
  const [model, setModel] = useState(settings.novelai.model)
  const [sameSeed, setSameSeed] = useState(true)
  const [useReference, setUseReference] = useState(false)
  const [refMode, setRefMode] = useState<NovelAiReference['mode']>('character&style')
  // Lower than NovelAI's usual 1: the reference is the very picture being remade, so
  // at full strength it copies the old face (expression included) and over-sharpens.
  const [refStrength, setRefStrength] = useState(0.6)
  // Expression tags weighted up so they win over the face in the original.
  const [stronger, setStronger] = useState(true)
  // Expressions of one outfit should all wear it, so "same outfit" starts on.
  const [sameOutfit, setSameOutfit] = useState(true)
  const [rows, setRows] = useState<PackRow[]>(() =>
    EXPRESSION_PRESETS.map((p) => ({ label: p.label, tags: EXPRESSION_TAGS[p.label] ?? p.label, checked: false }))
  )
  const [custom, setCustom] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  // Expressions this outfit already has a picture for.
  const have = useMemo(
    () => new Set((gallery?.images ?? []).filter((i) => i.outfit === cleanOutfitLabel(outfit)).map((i) => i.label).filter(Boolean)),
    [gallery, outfit]
  )

  // Tick the usual expressions the character doesn't have a picture for yet.
  useEffect(() => {
    setRows((rs) => rs.map((r) => ({ ...r, checked: DEFAULT_PACK.includes(r.label) && !have.has(r.label) })))
    // only on open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  const take = (result: NovelAiReadResult) => {
    setSource(result)
    setPreviewUrl(URL.createObjectURL(new Blob([result.data as BlobPart], { type: 'image/png' })))
    setInfo(result.info)
    if (result.info) {
      setModel(result.info.model ?? settings.novelai.model)
      setReadError(null)
    } else {
      setReadError(
        'No picture settings were found in this picture. Use the original PNG from NovelAI, Forge or Worldkeeper itself: sites like Discord or Twitter remove them, and so does converting to JPG.'
      )
    }
  }

  const read = async (request: Parameters<typeof api.novelaiReadImage>[0]) => {
    setReading(true)
    try {
      take(await call(api.novelaiReadImage(request)))
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setReading(false)
    }
  }

  useEffect(() => {
    if (startImage) void read({ owner, imageId: startImage.id })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const readFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > IMAGE_MAX_BYTES) return notify(`"${file.name}" is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB.`, 'error')
    await read({ upload: { name: file.name, data: new Uint8Array(await file.arrayBuffer()) } })
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    void readFile(e.dataTransfer.files[0])
  }

  const addCustom = () => {
    const label = cleanExpressionLabel(custom)
    if (!label) return
    if (rows.some((r) => r.label === label)) setRows(rows.map((r) => (r.label === label ? { ...r, checked: true } : r)))
    else setRows([...rows, { label, tags: expressionTags(label), checked: true }])
    setCustom('')
  }

  const chosen = rows.filter((r) => r.checked && r.tags.trim())
  const family = novelAiModel(model).family
  const maxStrength = family === 'v5' ? 5 : 1
  const strength = Math.min(refStrength, maxStrength)

  const start = async () => {
    if (!info || !source) return
    let reference: NovelAiReference | null = null
    if (useReference && !local) {
      try {
        reference = { image: await prepareReference(source.data, model), mode: refMode, strength, ...(family === 'v5' ? { sameOutfit } : {}) }
      } catch (e) {
        return notify((e as Error).message, 'error')
      }
    }
    const base: Omit<NovelAiJob, 'prompt' | 'characters'> = {
      model,
      negativePrompt: info.negativePrompt,
      useCoords: info.useCoords,
      width: info.width,
      height: info.height,
      steps: info.steps,
      scale: info.scale,
      cfgRescale: info.cfgRescale,
      sampler: info.sampler,
      noiseSchedule: info.noiseSchedule,
      seed: sameSeed ? info.seed : null,
      reference,
      extras: info.extras
    }
    await onRun(
      chosen.map((r) => {
        const { prompt, characters } = withExpression(info, r.tags, stronger && !local ? EXPRESSION_EMPHASIS : 1)
        const withTheirLora = local ? withLora(prompt, gallery?.lora) : prompt
        return { label: r.label, job: { ...base, prompt: withTheirLora, characters }, setPortrait: false, saveLabel: r.label, saveOutfit: cleanOutfitLabel(outfit) }
      })
    )
  }

  const pictures = (gallery?.images ?? []).filter((i) => i.fileName.toLowerCase().endsWith('.png'))

  return (
    <div className="novelai-form">
      <div
        className={`novelai-source${dragging ? ' dragging' : ''}`}
        onDragEnter={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {previewUrl ? (
          <img className="novelai-source-img" src={previewUrl} alt={source?.fileName ?? ''} />
        ) : (
          <div className="novelai-source-empty">
            <FileImage size={26} />
          </div>
        )}
        <div className="novelai-source-text">
          <p>
            <b>Start from a {local ? '' : 'NovelAI '}picture of {name.split(' ')[0]}.</b>{' '}
            {local ? 'Pictures made here, in Forge or in Automatic1111 work. ' : ''}Worldkeeper reads the prompt, seed and settings
            saved inside it and makes it again with a different expression each time.
          </p>
          <div className="row">
            <button className="button" disabled={reading || running} onClick={() => fileInput.current?.click()}>
              <FileImage size={14} /> {reading ? 'Reading…' : 'Choose a PNG…'}
            </button>
            <span className="muted small">or drop it here</span>
          </div>
          <input ref={fileInput} type="file" accept="image/png" hidden onChange={(e) => void readFile(e.target.files?.[0])} />
          {pictures.length > 0 && (
            <div className="novelai-pick">
              <span className="small muted">Or use one from the gallery:</span>
              <div className="novelai-pick-row">
                {pictures.slice(0, 12).map((p) => (
                  <button key={p.id} className="persona-strip-thumb" disabled={reading || running} onClick={() => void read({ owner, imageId: p.id })} title={p.fileName}>
                    <img src={p.url} alt={p.fileName} />
                  </button>
                ))}
              </div>
            </div>
          )}
          {readError && <p className="small danger-text">{readError}</p>}
        </div>
      </div>

      {info && (
        <>
          <div className="novelai-found">
            <span className="pill">{info.source || 'Unknown model'}</span>
            <span className="pill">
              {info.width} × {info.height}
            </span>
            <span className="pill">{info.steps} steps</span>
            <span className="pill">{info.sampler}</span>
            <span className="pill">seed {info.seed ?? 'unknown'}</span>
          </div>
          <label className="field">
            <span className="field-label">Prompt from the picture</span>
            <textarea className="input" rows={3} value={info.prompt} onChange={(e) => setInfo({ ...info, prompt: e.target.value })} />
            <span className="hint">Face tags like smile or blush are taken out before each expression's tags go in.</span>
          </label>
          {info.characters.map((c, i) => (
            <label className="field" key={i}>
              <span className="field-label">Character {i + 1} prompt{i === 0 ? ' (gets the expression)' : ''}</span>
              <textarea
                className="input"
                rows={2}
                value={c.prompt}
                onChange={(e) => setInfo({ ...info, characters: info.characters.map((x, n) => (n === i ? { ...x, prompt: e.target.value } : x)) })}
              />
            </label>
          ))}
          <div className="field-grid">
            {local ? (
              <p className="hint">Made with the picture model in Settings → Pictures. Use the same model that made this picture for the closest match.</p>
            ) : (
            <label className="field">
              <span className="field-label">Model</span>
              <select className="input" value={model} onChange={(e) => setModel(e.target.value)}>
                {NOVELAI_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              {!info.model && <span className="hint warn-text">Couldn't tell which model made it. Pick the one you used.</span>}
            </label>
            )}
            <label className="checkbox novelai-check">
              <input type="checkbox" checked={sameSeed} disabled={info.seed === null} onChange={(e) => setSameSeed(e.target.checked)} />
              Same seed (keeps the pose and look closest)
            </label>
            {!local && (
              <label className="checkbox novelai-check">
                <input type="checkbox" checked={stronger} onChange={(e) => setStronger(e.target.checked)} />
                Stronger expressions (weights the expression tags {EXPRESSION_EMPHASIS}×)
              </label>
            )}
          </div>

          <label className="field">
            <span className="field-label">Outfit set (optional)</span>
            <input
              className="input"
              list="novelai-outfit-presets"
              value={outfit}
              maxLength={30}
              placeholder="Leave empty for the usual look, or e.g. pajamas"
              onChange={(e) => setOutfit(e.target.value)}
            />
            <datalist id="novelai-outfit-presets">
              {OUTFIT_PRESETS.map((p) => (
                <option key={p.label} value={p.label} />
              ))}
            </datalist>
            <span className="hint">
              To make a new outfit, change the clothing tags in the prompt above (for example school uniform → pajamas). The pictures
              are saved as that outfit's set, and visual novel mode uses them when the story puts {name.split(' ')[0]} in it.
            </span>
          </label>

          <span className="field-label">Expressions to make</span>
          <div className="novelai-expressions">
            {rows.map((r, i) => (
              <div key={r.label} className={`novelai-expression${r.checked ? ' checked' : ''}`}>
                <label className="checkbox">
                  <input type="checkbox" checked={r.checked} onChange={(e) => setRows(rows.map((x, n) => (n === i ? { ...x, checked: e.target.checked } : x)))} />
                  {r.label}
                  {have.has(r.label) && <span className="pill novelai-has" title="There's already a picture with this expression">has one</span>}
                </label>
                <input
                  className="input novelai-tags"
                  value={r.tags}
                  aria-label={`Tags for ${r.label}`}
                  onChange={(e) => setRows(rows.map((x, n) => (n === i ? { ...x, tags: e.target.value } : x)))}
                />
              </div>
            ))}
          </div>
          <div className="row">
            <input
              className="input"
              value={custom}
              placeholder="Your own expression, e.g. battle-ready"
              maxLength={30}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addCustom()}
            />
            <button className="button" onClick={addCustom} disabled={!custom.trim()}>
              <Plus size={14} /> Add
            </button>
          </div>

          {!local && (
          <div className="novelai-reference">
            <label className="checkbox">
              <input type="checkbox" checked={useReference} onChange={(e) => setUseReference(e.target.checked)} />
              Keep the face closer: send this picture as a character reference (+{REFERENCE_ANLAS} Anlas per picture)
            </label>
            {useReference && (
              <div className="field-grid">
                <label className="field">
                  <span className="field-label">Copy</span>
                  <select className="input" value={refMode} onChange={(e) => setRefMode(e.target.value as NovelAiReference['mode'])}>
                    <option value="character&style">Character and art style</option>
                    <option value="character">Character only</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Strength: {strength}</span>
                  <input type="range" min={0} max={maxStrength} step={0.05} value={strength} onChange={(e) => setRefStrength(Number(e.target.value))} />
                </label>
                <label className="checkbox novelai-check novelai-same-outfit">
                  <input type="checkbox" checked={family === 'v5' && sameOutfit} disabled={family !== 'v5'} onChange={(e) => setSameOutfit(e.target.checked)} />
                  Same outfit (keep the clothes from this picture)
                </label>
                <span className="hint novelai-same-outfit">
                  With the same seed the look already stays close, so keep the strength low (about 0.5 to 0.7). High strength copies the
                  old face, so the expression barely changes, and every picture comes out harsher.{' '}
                  {family !== 'v5'
                    ? 'Only V5 models have this. On V4.5 the clothing tags in the prompt keep the outfit.'
                    : sameOutfit
                      ? 'Like NovelAI\'s "Prefer same outfit". Turn it off when you changed the clothing tags to make a new outfit.'
                      : 'Off: NovelAI copies the face but may change the clothes. Turn it on to keep this outfit in every expression.'}
                </span>
              </div>
            )}
          </div>
          )}

          <div className="novelai-summary">
            <p className="small">
              This makes <b>{chosen.length}</b> picture{chosen.length === 1 ? '' : 's'} with {local ? 'your picture program' : novelAiModel(model).label} at {info.width} × {info.height},{' '}
              {info.steps} steps, {sameSeed && info.seed !== null ? `seed ${info.seed}` : 'random seeds'}
              {useReference && !local ? `, with a character reference${family === 'v5' && sameOutfit ? ' (same outfit)' : ''}` : ''}. Each is saved to {name.split(' ')[0]}'s gallery tagged with its expression.
            </p>
            <CostLine count={Math.max(1, chosen.length)} job={{ width: info.width, height: info.height, steps: info.steps, reference: useReference && !local }} opus={opus} local={local} />
          </div>
          <div className="novelai-go">
            <button className="button primary" disabled={disabled || running || chosen.length === 0} onClick={() => void start()}>
              <Wand2 size={14} /> Make {chosen.length} picture{chosen.length === 1 ? '' : 's'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
