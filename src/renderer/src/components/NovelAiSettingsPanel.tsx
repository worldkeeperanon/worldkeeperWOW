import { useState } from 'react'
import { PlugZap } from 'lucide-react'
import {
  COMFY_SAMPLERS,
  COMFY_SCHEDULERS,
  DEFAULT_COMFY_URL,
  DEFAULT_LOCAL_IMAGE_URL,
  DEFAULT_NOVELAI_NEGATIVE,
  DEFAULT_NOVELAI_QUALITY,
  DEFAULT_NOVELAI_STYLE,
  LOCAL_SAMPLERS,
  NOVELAI_MODELS,
  NOVELAI_SAMPLERS,
  NOVELAI_SIZES,
  type LocalImageInfo
} from '@shared/novelai'
import type { ImageProvider, NovelAiSettings } from '@shared/types'
import { api, call } from '../api'

/**
 * Settings → Pictures. First you choose who makes pictures: NovelAI (your account,
 * token saved encrypted on this PC) or a picture program on your own PC (KoboldCpp,
 * Forge or Automatic1111). The rest are the defaults every pictures window starts with.
 */
export function NovelAiSettingsPanel({
  value,
  token,
  onToken,
  onChange,
  onRemoveToken
}: {
  value: NovelAiSettings
  /** A new token typed but not saved yet ('' = unchanged). */
  token: string
  onToken: (token: string) => void
  onChange: (value: NovelAiSettings) => void
  onRemoveToken: () => void
}) {
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const set = <K extends keyof NovelAiSettings>(key: K, v: NovelAiSettings[K]) => onChange({ ...value, [key]: v })
  const comfy = value.provider === 'comfyui'
  const local = value.provider !== 'novelai'
  // The same boxes serve KoboldCpp/Forge and ComfyUI; these say which settings they change.
  const urlKey = comfy ? 'comfyUrl' : 'localUrl'
  const modelKey = comfy ? 'comfyModel' : 'localModel'
  const samplerKey = comfy ? 'comfySampler' : 'localSampler'
  const [localInfo, setLocalInfo] = useState<LocalImageInfo | null>(null)
  const sizeIndex = NOVELAI_SIZES.findIndex((s) => s.width === value.width && s.height === value.height)

  const test = async () => {
    setTesting(true)
    setResult(null)
    try {
      const account = await call(api.novelaiAccount(token.trim() || undefined))
      setResult({
        ok: true,
        message: `Connected. Plan: ${account.tierName}${account.active ? '' : ' (not active)'} · ${account.anlas.toLocaleString()} Anlas`
      })
    } catch (error) {
      setResult({ ok: false, message: (error as Error).message })
    } finally {
      setTesting(false)
    }
  }

  const testLocal = async () => {
    setTesting(true)
    setResult(null)
    try {
      const info = await call(api.localImageInfo(comfy ? 'comfyui' : 'local', value[urlKey]))
      setLocalInfo(info)
      const model =
        info.models.length === 1
          ? info.models[0]
          : info.models.length
            ? `${info.models.length} picture models`
            : 'no picture model listed'
      setResult({ ok: true, message: `Connected: ${model}.` })
    } catch (error) {
      setLocalInfo(null)
      setResult({ ok: false, message: (error as Error).message })
    } finally {
      setTesting(false)
    }
  }

  const samplers = localInfo?.samplers.length ? localInfo.samplers : comfy ? COMFY_SAMPLERS : LOCAL_SAMPLERS
  const schedulers = localInfo?.schedulers?.length ? localInfo.schedulers : COMFY_SCHEDULERS
  const models = localInfo?.models ?? []

  return (
    <section className="panel">
      <h2 className="panel-title">Pictures</h2>
      <p className="muted small">
        Portraits, expression packs, scene backgrounds, maps and CGs. Choose who makes them; every pictures window uses
        this choice.
      </p>
      <label className="field">
        <span className="field-label">Picture maker</span>
        <select
          className="input"
          value={value.provider}
          onChange={(e) => {
            setResult(null)
            setLocalInfo(null)
            set('provider', e.target.value as ImageProvider)
          }}
        >
          <option value="novelai">NovelAI (online, your account)</option>
          <option value="local">On this PC: KoboldCpp, Forge or Automatic1111</option>
          <option value="comfyui">On this PC: ComfyUI</option>
        </select>
      </label>

      {local ? (
        <>
          <p className="muted small">
            Pictures are made by a picture program running on your PC. They never leave your PC and cost nothing, but
            the program needs a picture model loaded and room on your graphics card next to your chat model.
          </p>
          <label className="field">
            <span className="field-label">Address</span>
            <input
              className="input"
              value={value[urlKey]}
              placeholder={comfy ? DEFAULT_COMFY_URL : DEFAULT_LOCAL_IMAGE_URL}
              onChange={(e) => {
                setLocalInfo(null)
                set(urlKey, e.target.value)
              }}
            />
            {comfy ? (
              <span className="hint">
                ComfyUI's address, {DEFAULT_COMFY_URL} unless you changed it. Worldkeeper sends it a ready-made workflow,
                so nothing needs setting up in ComfyUI beyond a checkpoint (and LoRAs) in its models folders.
              </span>
            ) : (
              <span className="hint">
                KoboldCpp: {DEFAULT_LOCAL_IMAGE_URL} (the same program as your chat AI, with an image model loaded in its
                Image Gen tab). Forge or Automatic1111: http://127.0.0.1:7860, started with --api.
              </span>
            )}
          </label>
          <div className="row">
            <button className="button" onClick={testLocal} disabled={testing || !value[urlKey].trim()}>
              <PlugZap size={15} /> {testing ? 'Checking…' : 'Check connection'}
            </button>
            {result && <span className={result.ok ? 'ok-text' : 'danger-text'}>{result.message}</span>}
          </div>
        </>
      ) : (
        <>
          <label className="field">
            <span className="field-label">Persistent API token</span>
            <div className="row">
              <input
                className="input"
                type="password"
                value={token}
                placeholder={value.hasToken ? '•••••••• (saved, type to replace)' : 'pst-…'}
                onChange={(e) => onToken(e.target.value)}
                autoComplete="off"
              />
              {value.hasToken && (
                <button className="button" onClick={onRemoveToken}>
                  Remove
                </button>
              )}
            </div>
            <span className="hint">
              On novelai.net: Account Settings → Account → Get Persistent API Token. It's stored encrypted with Windows'
              own protection and only ever sent to NovelAI. Never paste it anywhere else.
            </span>
          </label>
          <div className="row">
            <button className="button" onClick={test} disabled={testing || (!token.trim() && !value.hasToken)}>
              <PlugZap size={15} /> {testing ? 'Checking…' : 'Check token'}
            </button>
            {result && <span className={result.ok ? 'ok-text' : 'danger-text'}>{result.message}</span>}
          </div>
        </>
      )}

      <div className="field-grid">
        {local ? (
          <label className="field">
            <span className="field-label">Picture model</span>
            <select className="input" value={value[modelKey]} onChange={(e) => set(modelKey, e.target.value)}>
              <option value="">{comfy ? 'The first checkpoint ComfyUI lists' : 'Whatever the program has loaded'}</option>
              {value[modelKey] && !models.includes(value[modelKey]) && (
                <option value={value[modelKey]}>{value[modelKey]}</option>
              )}
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            {!localInfo && <span className="hint">Check connection to list the program's models.</span>}
          </label>
        ) : (
          <label className="field">
            <span className="field-label">Model</span>
            <select className="input" value={value.model} onChange={(e) => set('model', e.target.value)}>
              {NOVELAI_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span className="field-label">Picture size</span>
          <select
            className="input"
            value={sizeIndex < 0 ? '' : String(sizeIndex)}
            onChange={(e) => {
              const size = NOVELAI_SIZES[Number(e.target.value)]
              if (size) onChange({ ...value, width: size.width, height: size.height })
            }}
          >
            {sizeIndex < 0 && <option value="">{`${value.width} × ${value.height}`}</option>}
            {NOVELAI_SIZES.map((s, i) => (
              <option key={s.label} value={i}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Steps: {value.steps}</span>
          <input
            type="range"
            min={10}
            max={50}
            value={value.steps}
            onChange={(e) => set('steps', Number(e.target.value))}
          />
          {!local && value.steps > 28 && (
            <span className="hint warn-text">More than 28 steps costs Anlas, even on Opus.</span>
          )}
        </label>
        <label className="field">
          <span className="field-label">Prompt guidance: {value.scale}</span>
          <input
            type="range"
            min={1}
            max={10}
            step={0.5}
            value={value.scale}
            onChange={(e) => set('scale', Number(e.target.value))}
          />
        </label>
        {local ? (
          <label className="field">
            <span className="field-label">Sampler</span>
            <select className="input" value={value[samplerKey]} onChange={(e) => set(samplerKey, e.target.value)}>
              {!samplers.includes(value[samplerKey]) && <option value={value[samplerKey]}>{value[samplerKey]}</option>}
              {samplers.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="field">
            <span className="field-label">Sampler</span>
            <select className="input" value={value.sampler} onChange={(e) => set('sampler', e.target.value)}>
              {NOVELAI_SAMPLERS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
        )}
        {comfy && (
          <label className="field">
            <span className="field-label">Scheduler</span>
            <select className="input" value={value.comfyScheduler} onChange={(e) => set('comfyScheduler', e.target.value)}>
              {!schedulers.includes(value.comfyScheduler) && (
                <option value={value.comfyScheduler}>{value.comfyScheduler}</option>
              )}
              {schedulers.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {local && (
        <p className="hint">
          LoRAs: give a character their LoRA in their pictures window, and every picture of them uses it
          {comfy ? '' : ' (Forge and Automatic1111 read it; KoboldCpp may ignore it)'}.
          {localInfo?.loras?.length ? ` ${localInfo.loras.length} LoRAs found.` : ''}
        </p>
      )}
      <label className="field">
        <span className="field-label">Style tags for portraits</span>
        <input
          className="input"
          value={value.styleTags}
          placeholder={DEFAULT_NOVELAI_STYLE}
          onChange={(e) => set('styleTags', e.target.value)}
        />
        <span className="hint">
          Added after the character's own tags: framing, background, or an art style you like.
        </span>
      </label>
      <label className="field">
        <span className="field-label">Quality tags</span>
        <input
          className="input"
          value={value.qualityTags}
          placeholder={DEFAULT_NOVELAI_QUALITY}
          onChange={(e) => set('qualityTags', e.target.value)}
        />
      </label>
      <label className="field">
        <span className="field-label">Undesired content (negative prompt)</span>
        <textarea
          className="input"
          rows={3}
          value={value.negativePrompt}
          onChange={(e) => set('negativePrompt', e.target.value)}
        />
      </label>
      <button
        className="button small"
        onClick={() =>
          onChange({
            ...value,
            styleTags: DEFAULT_NOVELAI_STYLE,
            qualityTags: DEFAULT_NOVELAI_QUALITY,
            negativePrompt: DEFAULT_NOVELAI_NEGATIVE
          })
        }
      >
        Reset tags to the defaults
      </button>
    </section>
  )
}
