import { cleanLocalUrl, type LocalImageInfo, type NovelAiJob } from '@shared/novelai'
import { isPng, readPngText, writePngText } from './pngMeta'
import { randomSeed } from './novelaiClient'

// Talks to a picture program running on your own PC.
//
// KoboldCpp, Stable Diffusion WebUI Forge and Automatic1111 all understand the same
// "A1111" picture API, so one connection works with any of them:
//
//   POST <address>/sdapi/v1/txt2img     makes a picture (answer: { images: [base64 PNG] })
//   GET  <address>/sdapi/v1/sd-models   the picture models it has
//   GET  <address>/sdapi/v1/samplers    the samplers it knows
//
// Nothing leaves your PC, and nothing costs Anlas. KoboldCpp listens on
// http://localhost:5001; Forge and Automatic1111 on http://127.0.0.1:7860 (they must
// be started with --api for this to work).

export interface LocalImageOptions {
  url: string
  /** '' = whatever the program has loaded. */
  model: string
  sampler: string
  fetch?: typeof fetch
}

/**
 * One prompt for the whole picture. Local programs have no separate prompt per
 * character like NovelAI V4, so character prompts are added to the main prompt.
 */
export function flattenPrompt(job: Pick<NovelAiJob, 'prompt' | 'characters'>): string {
  return [job.prompt, ...job.characters.map((c) => c.prompt)].map((p) => (p ?? '').trim()).filter(Boolean).join(', ')
}

/** The JSON body for one picture. Kept separate from the network call so it can be tested. */
export function buildLocalRequest(job: NovelAiJob, seed: number, opts: Pick<LocalImageOptions, 'model' | 'sampler'>): Record<string, unknown> {
  const prompt = flattenPrompt(job)
  const negative = [job.negativePrompt, ...job.characters.map((c) => c.negativePrompt)]
    .map((p) => (p ?? '').trim())
    .filter(Boolean)
    .join(', ')
  const body: Record<string, unknown> = {
    prompt,
    negative_prompt: negative,
    width: job.width,
    height: job.height,
    steps: job.steps,
    cfg_scale: job.scale,
    sampler_name: opts.sampler,
    seed,
    n_iter: 1,
    batch_size: 1,
    // Forge and Automatic1111 would otherwise keep a copy in their own outputs folder.
    save_images: false,
    send_images: true
  }
  if (opts.model.trim()) {
    // Forge and Automatic1111 switch to this model for the picture. KoboldCpp has
    // only the one model it was started with and ignores it.
    body.override_settings = { sd_model_checkpoint: opts.model.trim() }
    body.override_settings_restore_afterwards = false
  }
  return body
}

/**
 * The settings a picture was made with, written into the PNG the way Forge and
 * Automatic1111 do it ("parameters"). Expression packs read it back to make the
 * same picture again with another expression.
 */
export function a1111Parameters(job: NovelAiJob, seed: number, opts: Pick<LocalImageOptions, 'model' | 'sampler'>): string {
  const body = buildLocalRequest(job, seed, opts)
  const lines = [String(body.prompt)]
  if (body.negative_prompt) lines.push(`Negative prompt: ${String(body.negative_prompt)}`)
  const extras = [
    `Steps: ${job.steps}`,
    `Sampler: ${opts.sampler}`,
    `CFG scale: ${job.scale}`,
    `Seed: ${seed}`,
    `Size: ${job.width}x${job.height}`,
    ...(opts.model.trim() ? [`Model: ${opts.model.trim().replace(/,/g, ' ')}`] : []),
    'Made with: Worldkeeper (local)'
  ]
  lines.push(extras.join(', '))
  return lines.join('\n')
}

async function reach(url: string, init: RequestInit, doFetch: typeof fetch, signal?: AbortSignal): Promise<Response> {
  try {
    return await doFetch(url, { ...init, signal })
  } catch (error) {
    if (signal?.aborted) throw new Error('Stopped.')
    throw new Error(
      `Could not reach your picture program at ${new URL(url).origin}. Is it running, with a picture model loaded? (${(error as Error).message})`
    )
  }
}

async function describeError(response: Response): Promise<string> {
  let detail = ''
  try {
    const text = await response.text()
    try {
      const json = JSON.parse(text) as { detail?: unknown; error?: unknown; message?: unknown }
      const d = json.detail ?? json.error ?? json.message
      detail = typeof d === 'string' ? d : JSON.stringify(d ?? text)
    } catch {
      detail = text
    }
  } catch {
    // no body
  }
  detail = detail.trim().slice(0, 300)
  if (response.status === 404)
    return 'Your picture program does not offer pictures at this address. In KoboldCpp, load an image model (Image Gen tab); Forge and Automatic1111 must be started with --api.'
  return `Your picture program answered with an error (${response.status}).${detail ? ` ${detail}` : ''}`
}

/** Makes one picture on your PC. Returns the PNG file and the seed that was used. */
export async function generateLocalImage(
  job: NovelAiJob,
  opts: LocalImageOptions & { signal?: AbortSignal }
): Promise<{ png: Buffer; seed: number }> {
  const doFetch = opts.fetch ?? fetch
  const seed = job.seed ?? randomSeed()
  const response = await reach(
    `${cleanLocalUrl(opts.url)}/sdapi/v1/txt2img`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(buildLocalRequest(job, seed, opts)) },
    doFetch,
    opts.signal
  )
  if (!response.ok) throw new Error(await describeError(response))
  let json: { images?: unknown }
  try {
    json = (await response.json()) as { images?: unknown }
  } catch {
    throw new Error('Your picture program answered, but not with a picture.')
  }
  const first = Array.isArray(json.images) ? json.images[0] : null
  if (typeof first !== 'string' || !first) throw new Error('Your picture program answered, but no picture was in the answer.')
  const png = Buffer.from(first.replace(/^data:image\/\w+;base64,/, ''), 'base64')
  if (!isPng(png)) throw new Error('Your picture program sent something that is not a PNG picture.')
  // Keep the program's own notes if it wrote any; otherwise write ours, so expression packs work.
  const text = readPngText(png)
  const out = text.parameters ? png : writePngText(png, 'parameters', a1111Parameters(job, seed, opts))
  return { png: out, seed }
}

/** "Check connection": the models and samplers your picture program offers. */
export async function getLocalInfo(opts: Pick<LocalImageOptions, 'url' | 'fetch'>): Promise<LocalImageInfo> {
  const doFetch = opts.fetch ?? fetch
  const base = cleanLocalUrl(opts.url)
  const modelsResponse = await reach(`${base}/sdapi/v1/sd-models`, {}, doFetch)
  if (!modelsResponse.ok) throw new Error(await describeError(modelsResponse))
  const rawModels = (await modelsResponse.json().catch(() => [])) as unknown
  const models = (Array.isArray(rawModels) ? rawModels : [])
    .map((m) => (m && typeof m === 'object' ? String((m as { title?: unknown; model_name?: unknown }).title ?? (m as { model_name?: unknown }).model_name ?? '') : ''))
    .filter(Boolean)
  let samplers: string[] = []
  try {
    const samplersResponse = await reach(`${base}/sdapi/v1/samplers`, {}, doFetch)
    if (samplersResponse.ok) {
      const raw = (await samplersResponse.json()) as unknown
      samplers = (Array.isArray(raw) ? raw : [])
        .map((s) => (s && typeof s === 'object' ? String((s as { name?: unknown }).name ?? '') : ''))
        .filter(Boolean)
    }
  } catch {
    // Some programs have no sampler list; the usual names still work.
  }
  // Forge and Automatic1111 list their LoRAs; KoboldCpp doesn't.
  let loras: string[] = []
  try {
    const lorasResponse = await reach(`${base}/sdapi/v1/loras`, {}, doFetch)
    if (lorasResponse.ok) {
      const raw = (await lorasResponse.json()) as unknown
      loras = (Array.isArray(raw) ? raw : [])
        .map((l) => (l && typeof l === 'object' ? String((l as { name?: unknown }).name ?? '') : ''))
        .filter(Boolean)
    }
  } catch {
    // no LoRA list
  }
  return { models, samplers, ...(loras.length ? { loras } : {}) }
}
