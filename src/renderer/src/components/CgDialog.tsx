import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Loader2, Plus, RefreshCw, Sparkles, Square, X } from 'lucide-react'
import {
  addTags,
  CG_SIZES,
  DEFAULT_CG_STYLE,
  MAX_CG_REFERENCES,
  NOVELAI_MODELS,
  isLocalImages,
  novelAiModel,
  REFERENCE_ANLAS,
  type NovelAiAccount,
  type NovelAiJob,
  type NovelAiReference
} from '@shared/novelai'
import { matchCharacter } from '@shared/characterMatch'
import type { AppSettings, CgView, CharacterPortrait } from '@shared/types'
import { api, call } from '../api'
import { Modal } from './Modal'
import { AccountLine, CostLine, prepareReference } from './NovelAiDialog'
import { loraBaseName, withLora } from '@shared/lora'
import type { Notify } from './Toasts'

/**
 * Making a CG, in three steps:
 *   1. The prompt: what is happening (your words, or "Ask the AI") and the NovelAI tags.
 *   2. NovelAI makes the picture.
 *   3. You look at it: "Use this CG" keeps it in the CG gallery and shows it in the
 *      chat; "Try again" makes another; "Back to the prompt" lets you change it.
 * Nothing is saved before step 3.
 */
export function CgDialog({
  conversationId,
  messageId,
  notify,
  onClose,
  onSaved
}: {
  conversationId: string
  /** The message on screen, kept with the CG so you know where in the story it was. */
  messageId: string | null
  notify: Notify
  onClose: () => void
  onSaved: (cg: CgView) => void
}) {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [account, setAccount] = useState<NovelAiAccount | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [style, setStyle] = useState(DEFAULT_CG_STYLE)
  const [quality, setQuality] = useState('')
  const [negative, setNegative] = useState('')
  const [model, setModel] = useState('')
  const [size, setSize] = useState(0)
  const [more, setMore] = useState(false)
  const [writing, setWriting] = useState(false)
  const [step, setStep] = useState<'prompt' | 'making' | 'preview'>('prompt')
  const [result, setResult] = useState<{ data: Uint8Array; seed: number; url: string; job: NovelAiJob } | null>(null)
  const [saving, setSaving] = useState(false)
  /** Precise Reference: send the portraits of the characters in the scene along (costs Anlas). */
  const [useRefs, setUseRefs] = useState(false)
  const [portraits, setPortraits] = useState<CharacterPortrait[] | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [refMode, setRefMode] = useState<NovelAiReference['mode']>('character')
  const [refStrength, setRefStrength] = useState(1)
  const closedRef = useRef(false)
  /** Local pictures: the LoRAs of the characters in the scene, and which ones you switched off. */
  const [sceneLoras, setSceneLoras] = useState<CharacterPortrait[]>([])
  const [loraOff, setLoraOff] = useState<string[]>([])

  useEffect(() => {
    void call(api.getSettings()).then((s) => {
      setSettings(s)
      setQuality(s.novelai.qualityTags)
      setNegative(s.novelai.negativePrompt)
      setModel(s.novelai.model)
    })
    return () => {
      closedRef.current = true
    }
  }, [])

  // The preview's address points at the picture in memory; free it when it changes.
  useEffect(() => () => {
    if (result) URL.revokeObjectURL(result.url)
  }, [result])

  const refreshAccount = useCallback(() => {
    void call(api.novelaiAccount())
      .then((a) => {
        setAccount(a)
        setAccountError(null)
      })
      .catch((e: Error) => setAccountError(e.message))
  }, [])
  const localPictures = isLocalImages(settings?.novelai)
  // Local pictures: find who in the scene has a LoRA, once.
  useEffect(() => {
    if (!localPictures) return
    void Promise.all([call(api.listCharacterPortraits()), call(api.cgSceneNames(conversationId))])
      .then(([all, scene]) => {
        if (closedRef.current) return
        const found = [...scene.characters, scene.player]
          .map((name) => matchCharacter(name, all))
          .filter((c): c is CharacterPortrait => c !== null && !!c.lora)
        setSceneLoras(found.filter((c, i) => found.findIndex((x) => x.characterId === c.characterId) === i))
      })
      .catch(() => {})
  }, [localPictures, conversationId])
  useEffect(() => {
    if (settings?.novelai.hasToken && !localPictures) refreshAccount()
  }, [settings?.novelai.hasToken, localPictures, refreshAccount])

  // The first time references are switched on: everyone with a portrait, and who is in the scene.
  const turnOnRefs = async (on: boolean) => {
    setUseRefs(on)
    if (!on || portraits) return
    try {
      const [all, scene] = await Promise.all([call(api.listCharacterPortraits()), call(api.cgSceneNames(conversationId))])
      if (closedRef.current) return
      setPortraits(all)
      const inScene = [...scene.characters, scene.player]
        .map((name) => matchCharacter(name, all))
        .filter((c): c is CharacterPortrait => c !== null)
      setChosen([...new Set(inScene.map((c) => c.characterId))].slice(0, MAX_CG_REFERENCES))
    } catch (e) {
      notify((e as Error).message, 'error')
      setPortraits([])
    }
  }

  /** Reads the chosen portraits and fits each to the size NovelAI wants. */
  const buildReferences = async (forModel: string, strength: number): Promise<NovelAiReference[]> => {
    if (!useRefs || !portraits || localPictures) return []
    const list: NovelAiReference[] = []
    for (const id of chosen) {
      const who = portraits.find((p) => p.characterId === id)
      if (!who) continue
      const imageId = who.portraitUrl.split('/').pop() ?? ''
      const read = await call(api.novelaiReadImage({ owner: { where: 'world', id }, imageId }))
      list.push({ image: await prepareReference(read.data, forModel), mode: refMode, strength })
    }
    return list
  }

  const askAi = async () => {
    setWriting(true)
    try {
      const written = await call(api.novelaiWriteCgPrompt(conversationId, description))
      if (written && !closedRef.current) {
        setDescription(written.description)
        setTags(written.tags)
      }
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      if (!closedRef.current) setWriting(false)
    }
  }

  const stop = () => void call(api.novelaiStop()).catch(() => {})

  const title = step === 'preview' ? 'Your CG' : 'Make a CG'
  if (!settings) return <Modal title={title} wide onClose={onClose} footer={null}><p className="muted">Loading…</p></Modal>

  const n = settings.novelai
  const noToken = !localPictures && !n.hasToken
  const opus = account ? account.tier === 3 && account.active : null
  const { width, height } = CG_SIZES[size]
  // Without tags, the description itself is sent: newer NovelAI models understand plain sentences too.
  const subject = tags.trim() || description.trim()
  const usedLoras = localPictures ? sceneLoras.filter((c) => !loraOff.includes(c.characterId)) : []
  const prompt = usedLoras.reduce(
    (p, c) => withLora(p, c.lora),
    [subject, style, quality].map((t) => t.trim()).filter(Boolean).reduce((a, b) => addTags(a, b), '')
  )

  const family = novelAiModel(model).family
  const maxStrength = family === 'v5' ? 5 : 1
  const strength = Math.min(refStrength, maxStrength)
  const refCount = useRefs && !localPictures ? chosen.length : 0
  const byId = new Map((portraits ?? []).map((p) => [p.characterId, p]))

  const generate = async () => {
    setStep('making')
    let references: NovelAiReference[] = []
    try {
      references = await buildReferences(model, strength)
    } catch (e) {
      notify(`A reference portrait could not be read: ${(e as Error).message}`, 'error')
      setStep(result ? 'preview' : 'prompt')
      return
    }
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
      reference: references[0] ?? null,
      extraReferences: references.slice(1)
    }
    await makeWith(job)
  }

  /** Sends a job to NovelAI and shows the picture (Generate, and Try again with the same job). */
  const makeWith = async (job: NovelAiJob) => {
    setStep('making')
    try {
      const made = await call(api.novelaiGenerateCg(job))
      if (closedRef.current) return
      const url = URL.createObjectURL(new Blob([made.data as BlobPart], { type: 'image/png' }))
      setResult({ data: made.data, seed: made.seed, url, job })
      setStep('preview')
      refreshAccount()
    } catch (e) {
      if (closedRef.current) return
      notify((e as Error).message, 'error')
      setStep(result ? 'preview' : 'prompt')
    }
  }

  const keep = async () => {
    if (!result) return
    setSaving(true)
    try {
      const cg = await call(
        api.addCg({
          data: result.data,
          description: description.trim(),
          prompt: result.job.prompt,
          conversationId,
          messageId,
          width: result.job.width,
          height: result.job.height,
          seed: result.seed
        })
      )
      notify('CG saved to the gallery.')
      onSaved(cg)
    } catch (e) {
      notify((e as Error).message, 'error')
      setSaving(false)
    }
  }

  if (step !== 'prompt')
    return (
      <Modal
        title={title}
        wide
        onClose={step === 'making' || saving ? () => {} : onClose}
        footer={
          step === 'making' ? (
            <>
              <AccountLine account={account} error={accountError} local={localPictures} />
              <span className="spacer" />
              <button className="button danger" onClick={stop}>
                <Square size={13} /> Stop
              </button>
            </>
          ) : (
            <>
              <button className="button" disabled={saving} onClick={() => setStep('prompt')}>
                <ArrowLeft size={14} /> Back to the prompt
              </button>
              <span className="spacer" />
              <button className="button" disabled={saving} onClick={() => result && void makeWith(result.job)} title="Make another picture with the same prompt">
                <RefreshCw size={14} /> Try again
              </button>
              <button className="button primary" disabled={saving} onClick={() => void keep()}>
                <Check size={14} /> Use this CG
              </button>
            </>
          )
        }
      >
        <div className={`cg-preview${step === 'making' ? ' making' : ''}`}>
          {result && <img src={result.url} alt="The new CG" draggable={false} />}
          {step === 'making' && (
            <div className="cg-making">
              <Loader2 size={28} className="spin" />
              <span>Drawing your CG…</span>
            </div>
          )}
        </div>
        {step === 'preview' && (
          <label className="field cg-preview-description">
            <span className="field-label">What happened (saved with the CG)</span>
            <textarea className="input" rows={2} value={description} maxLength={1000} placeholder="A few words for the gallery…" onChange={(e) => setDescription(e.target.value)} />
          </label>
        )}
      </Modal>
    )

  return (
    <Modal
      title={title}
      wide
      onClose={onClose}
      footer={
        <>
          <AccountLine account={account} error={accountError} local={localPictures} />
          <span className="spacer" />
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={noToken || writing || !subject} onClick={() => void generate()}>
            <Sparkles size={14} /> Generate
          </button>
        </>
      }
    >
      {noToken && (
        <div className="callout warn">
          Add your NovelAI token in <b>Settings → Pictures</b> first, or choose to make pictures on this PC there. You can still write the prompt here.
        </div>
      )}
      <div className="novelai-form cg-form">
        <div className="field">
          <span className="field-label row-between">
            <label htmlFor="cg-description">What's happening</label>
            <button
              className="button small"
              onClick={() => void askAi()}
              disabled={writing}
              title={
                description.trim()
                  ? 'Ask your chat AI to turn what you wrote into a picture prompt'
                  : 'Ask your chat AI to describe the newest moment of the story and write the picture prompt'
              }
            >
              {writing ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} {writing ? 'Writing…' : 'Ask the AI'}
            </button>
          </span>
          <textarea
            id="cg-description"
            className="input"
            rows={3}
            value={description}
            maxLength={1000}
            placeholder="e.g. Mira pulls me out of the river at dawn, both of us soaked and laughing"
            onChange={(e) => setDescription(e.target.value)}
          />
          <span className="hint">
            Saved with the CG in the gallery. Leave it empty and press Ask the AI to have the newest moment of the story described for you.
          </span>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="cg-tags">
            Picture prompt (tags)
          </label>
          <textarea
            id="cg-tags"
            className="input"
            rows={3}
            value={tags}
            placeholder="1girl, 1boy, long silver hair, soaked clothes, river, dawn, laughing, from above, ..."
            onChange={(e) => setTags(e.target.value)}
          />
          <span className="hint">Check and edit the prompt before generating. If it is empty, what's happening is sent as it is.</span>
        </div>
        <div className="field-grid">
          <label className="field">
            <span className="field-label">Style</span>
            <input className="input" value={style} onChange={(e) => setStyle(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Size</span>
            <select className="input" value={size} onChange={(e) => setSize(Number(e.target.value))}>
              {CG_SIZES.map((s, i) => (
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
        {localPictures && sceneLoras.length > 0 && (
          <div className="cg-loras">
            <span className="small muted">LoRAs of who's in the scene:</span>
            {sceneLoras.map((c) => (
              <label key={c.characterId} className="checkbox small" title={c.lora ? loraBaseName(c.lora.name) : ''}>
                <input
                  type="checkbox"
                  checked={!loraOff.includes(c.characterId)}
                  onChange={(e) =>
                    setLoraOff((off) => (e.target.checked ? off.filter((x) => x !== c.characterId) : [...off, c.characterId]))
                  }
                />
                {c.name}
              </label>
            ))}
          </div>
        )}
        {localPictures ? (
          <p className="hint">Character references (keeping your own characters' faces) only work with NovelAI, so local CGs use the characters' LoRAs instead (set one in a character's pictures window).</p>
        ) : (
        <div className="novelai-reference cg-references">
          <label className="checkbox">
            <input type="checkbox" checked={useRefs} onChange={(e) => void turnOnRefs(e.target.checked)} />
            Use portraits as references (Precise Reference, +{REFERENCE_ANLAS} Anlas per portrait)
          </label>
          {useRefs && (
            <>
              <p className="hint">
                NovelAI looks at these portraits to draw the characters as they look in them: good for your own characters,
                who can't be drawn from their name.
              </p>
              {!portraits ? (
                <p className="muted small">Loading portraits…</p>
              ) : portraits.length === 0 ? (
                <p className="muted small">Nobody in this universe has a portrait yet. Add one in World memory → Characters.</p>
              ) : (
                <div className="cg-ref-list">
                  {chosen.map((id) => {
                    const who = byId.get(id)
                    if (!who) return null
                    return (
                      <span key={id} className="cg-ref-chip">
                        <img src={who.portraitUrl} alt="" draggable={false} />
                        {who.name}
                        <button className="icon-button tiny" onClick={() => setChosen((c) => c.filter((x) => x !== id))} aria-label={`Don't use ${who.name}`}>
                          <X size={12} />
                        </button>
                      </span>
                    )
                  })}
                  {chosen.length < MAX_CG_REFERENCES && portraits.some((p) => !chosen.includes(p.characterId)) && (
                    <label className="cg-ref-add">
                      <Plus size={13} />
                      <select
                        className="input"
                        value=""
                        aria-label="Add a portrait"
                        onChange={(e) => e.target.value && setChosen((c) => [...c, e.target.value])}
                      >
                        <option value="">{chosen.length ? 'Add someone…' : 'Choose who…'}</option>
                        {portraits
                          .filter((p) => !chosen.includes(p.characterId))
                          .map((p) => (
                            <option key={p.characterId} value={p.characterId}>
                              {p.name}
                              {p.isPersona ? ' (your persona)' : ''}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
              {chosen.length > 1 && (
                <p className="small warn-text">
                  NovelAI blends several character references together, so their looks can mix. One reference (for example your
                  own character) usually works best; canon characters can come from their names in the prompt.
                </p>
              )}
              <div className="field-grid">
                <label className="field">
                  <span className="field-label">Copy</span>
                  <select className="input" value={refMode} onChange={(e) => setRefMode(e.target.value as NovelAiReference['mode'])}>
                    <option value="character">Character only</option>
                    <option value="character&style">Character and art style</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Strength: {strength}</span>
                  <input type="range" min={0} max={maxStrength} step={0.05} value={strength} onChange={(e) => setRefStrength(Number(e.target.value))} />
                </label>
              </div>
            </>
          )}
        </div>
        )}
        <CostLine count={1} job={{ width, height, steps: n.steps, reference: refCount > 0 }} opus={opus} references={refCount} local={localPictures} />
      </div>
    </Modal>
  )
}
