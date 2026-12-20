import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, ImageUp, Loader2, RefreshCw, Sparkles, Square } from 'lucide-react'
import { addTags, isLocalImages, NOVELAI_MODELS, type NovelAiAccount, type NovelAiJob } from '@shared/novelai'
import type { AppSettings, MapPlace, WorldMapsView } from '@shared/types'
import { api, call } from '../api'
import { Modal } from './Modal'
import { AccountLine, CostLine } from './NovelAiDialog'
import type { Notify } from './Toasts'

/** Map sizes for NovelAI: the first two are free on Opus. */
const MAP_SIZES = [
  { label: 'Wide (1344 × 768)', width: 1344, height: 768 },
  { label: 'Landscape (1216 × 832)', width: 1216, height: 832 },
  { label: 'Square (1024 × 1024)', width: 1024, height: 1024 },
  { label: 'Big wide (1600 × 896)', width: 1600, height: 896 }
]
export const DEFAULT_MAP_STYLE = 'map, fantasy map, top-down, from above, no humans, scenery, detailed, illustration'
const MAP_NEGATIVE = 'people, person, character, 1girl, 1boy, text, watermark, signature, perspective, horizon'

/** Reads a picture's size in pixels. */
async function pictureSize(data: Uint8Array): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(new Blob([data as BlobPart]))
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return size
  } catch {
    return { width: 0, height: 0 }
  }
}

/**
 * Adds a map: upload your own picture (any map you like: hand-drawn, from a game
 * guide, a stylised city map) or have NovelAI draw one. You can say which place the
 * map shows, so its pin on a bigger map opens it.
 */
export function AddMapDialog({
  places,
  initialPlaceId,
  notify,
  onClose,
  onAdded
}: {
  places: MapPlace[]
  initialPlaceId: string | null
  notify: Notify
  onClose: () => void
  onAdded: (view: WorldMapsView, id: string) => void
}) {
  const [source, setSource] = useState<'upload' | 'novelai'>('upload')
  const [name, setName] = useState(places.find((p) => p.id === initialPlaceId)?.name ?? '')
  const [placeId, setPlaceId] = useState<string>(initialPlaceId ?? '')
  const [file, setFile] = useState<{ data: Uint8Array; name: string; url: string } | null>(null)
  const [saving, setSaving] = useState(false)

  // NovelAI
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [account, setAccount] = useState<NovelAiAccount | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [description, setDescription] = useState('')
  const [style, setStyle] = useState(DEFAULT_MAP_STYLE)
  const [size, setSize] = useState(0)
  const [model, setModel] = useState('')
  const [step, setStep] = useState<'form' | 'making' | 'preview'>('form')
  const closedRef = useRef(false)

  useEffect(() => {
    void call(api.getSettings()).then((s) => {
      setSettings(s)
      setModel(s.novelai.model)
    })
    return () => {
      closedRef.current = true
    }
  }, [])
  useEffect(() => () => {
    if (file) URL.revokeObjectURL(file.url)
  }, [file])

  const refreshAccount = useCallback(() => {
    void call(api.novelaiAccount())
      .then((a) => {
        setAccount(a)
        setAccountError(null)
      })
      .catch((e: Error) => setAccountError(e.message))
  }, [])
  const localPictures = isLocalImages(settings?.novelai)
  const canMake = localPictures || !!settings?.novelai.hasToken
  useEffect(() => {
    if (source === 'novelai' && settings?.novelai.hasToken && !localPictures) refreshAccount()
  }, [source, settings?.novelai.hasToken, localPictures, refreshAccount])

  // A place picked for the map gives the map its name, if you haven't typed one.
  const pickPlace = (id: string) => {
    const before = places.find((p) => p.id === placeId)?.name ?? ''
    setPlaceId(id)
    if (!name.trim() || name === before) setName(places.find((p) => p.id === id)?.name ?? '')
    if (!description.trim()) {
      const p = places.find((x) => x.id === id)
      if (p) setDescription([p.name, p.type, p.summary].filter(Boolean).join('. ').slice(0, 400))
    }
  }

  const choose = async (f: File | undefined) => {
    if (!f) return
    const data = new Uint8Array(await f.arrayBuffer())
    setFile({ data, name: f.name, url: URL.createObjectURL(new Blob([data as BlobPart])) })
    if (!name.trim()) setName(f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' '))
  }

  const save = async () => {
    if (!file) return
    setSaving(true)
    try {
      const { width, height } = await pictureSize(file.data)
      const added = await call(
        api.addMap({ name: name.trim() || 'Map', data: file.data, fileName: file.name, width, height, locationId: placeId || null })
      )
      notify('Map added. Switch on "Place pins" to put your places on it.')
      onAdded(added.view, added.id)
    } catch (e) {
      notify((e as Error).message, 'error')
      setSaving(false)
    }
  }

  const n = settings?.novelai
  const { width, height } = MAP_SIZES[size]
  const prompt = [description.trim(), style, n?.qualityTags ?? ''].map((t) => t.trim()).filter(Boolean).reduce((a, b) => addTags(a, b), '')
  const generate = async () => {
    if (!n) return
    const job: NovelAiJob = {
      model,
      prompt,
      negativePrompt: addTags(n.negativePrompt, MAP_NEGATIVE),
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
    setStep('making')
    try {
      const made = await call(api.novelaiGenerateCg(job))
      if (closedRef.current) return
      setFile({ data: made.data, name: `novelai-map-${made.seed}.png`, url: URL.createObjectURL(new Blob([made.data as BlobPart], { type: 'image/png' })) })
      setStep('preview')
      refreshAccount()
    } catch (e) {
      if (closedRef.current) return
      notify((e as Error).message, 'error')
      setStep(file ? 'preview' : 'form')
    }
  }

  if (source === 'novelai' && step !== 'form')
    return (
      <Modal
        title="Your map"
        wide
        onClose={step === 'making' || saving ? () => {} : onClose}
        footer={
          step === 'making' ? (
            <>
              <AccountLine account={account} error={accountError} local={localPictures} />
              <span className="spacer" />
              <button className="button danger" onClick={() => void call(api.novelaiStop()).catch(() => {})}>
                <Square size={13} /> Stop
              </button>
            </>
          ) : (
            <>
              <button className="button" disabled={saving} onClick={() => setStep('form')}>
                <ArrowLeft size={14} /> Back
              </button>
              <span className="spacer" />
              <button className="button" disabled={saving} onClick={() => void generate()}>
                <RefreshCw size={14} /> Try again
              </button>
              <button className="button primary" disabled={saving} onClick={() => void save()}>
                <Check size={14} /> Use this map
              </button>
            </>
          )
        }
      >
        <div className={`cg-preview${step === 'making' ? ' making' : ''}`}>
          {file && <img src={file.url} alt="The new map" draggable={false} />}
          {step === 'making' && (
            <div className="cg-making">
              <Loader2 size={28} className="spin" />
              <span>Drawing your map…</span>
            </div>
          )}
        </div>
      </Modal>
    )

  return (
    <Modal
      title="Add a map"
      wide
      onClose={onClose}
      footer={
        <>
          {source === 'novelai' && <AccountLine account={account} error={accountError} local={localPictures} />}
          <span className="spacer" />
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          {source === 'upload' ? (
            <button className="button primary" disabled={!file || saving} onClick={() => void save()}>
              <Check size={14} /> Add map
            </button>
          ) : (
            <button className="button primary" disabled={!canMake || !description.trim()} onClick={() => void generate()}>
              <Sparkles size={14} /> Generate
            </button>
          )}
        </>
      }
    >
      <div className="segmented" role="group" aria-label="Where the map comes from">
        <button className={`segment${source === 'upload' ? ' active' : ''}`} onClick={() => setSource('upload')}>
          <ImageUp size={14} /> Upload a picture
        </button>
        <button className={`segment${source === 'novelai' ? ' active' : ''}`} onClick={() => setSource('novelai')}>
          <Sparkles size={14} /> {localPictures ? 'Make on this PC' : 'Make with NovelAI'}
        </button>
      </div>
      <div className="field-grid">
        <label className="field">
          <span className="field-label">Name</span>
          <input className="input" value={name} maxLength={80} placeholder="e.g. Tokyo, The Known World" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">This map shows</span>
          <select className="input" value={placeId} onChange={(e) => pickPlace(e.target.value)}>
            <option value="">The whole world (or no one place)</option>
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span className="hint">Pick a place, and its pin on a bigger map opens this map.</span>
        </label>
      </div>

      {source === 'upload' ? (
        <label className={`map-drop${file ? ' has-file' : ''}`}>
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => void choose(e.target.files?.[0])} hidden />
          {file ? (
            <img src={file.url} alt="" draggable={false} />
          ) : (
            <span>
              <ImageUp size={26} />
              <br />
              Click to choose a map picture (PNG, JPG or WebP)
            </span>
          )}
        </label>
      ) : (
        <div className="novelai-form">
          {settings && !canMake && (
            <div className="callout warn">
              Add your NovelAI token in <b>Settings → Pictures</b> first, or choose to make pictures on this PC there.
            </div>
          )}
          <label className="field">
            <span className="field-label">What the map shows</span>
            <textarea
              className="input"
              rows={3}
              value={description}
              placeholder="e.g. a misty island city with a harbour, a castle on a hill, forests to the north"
              onChange={(e) => setDescription(e.target.value)}
            />
            <span className="hint">Picture models can't write place names reliably, so the map comes without labels: your pins name the places.</span>
          </label>
          <div className="field-grid">
            <label className="field">
              <span className="field-label">Style</span>
              <input className="input" value={style} onChange={(e) => setStyle(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Size</span>
              <select className="input" value={size} onChange={(e) => setSize(Number(e.target.value))}>
                {MAP_SIZES.map((s, i) => (
                  <option key={s.label} value={i}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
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
          {n && <CostLine count={1} job={{ width, height, steps: n.steps, reference: false }} opus={account ? account.tier === 3 && account.active : null} local={localPictures} />}
        </div>
      )}
    </Modal>
  )
}
