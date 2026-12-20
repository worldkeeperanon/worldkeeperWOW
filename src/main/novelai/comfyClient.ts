import { cleanLocalUrl, type LocalImageInfo, type NovelAiJob } from '@shared/novelai'
import { loraBaseName, parseLoraTags } from '@shared/lora'
import { isPng, readPngText, writePngText } from './pngMeta'
import { randomSeed } from './novelaiClient'
import { a1111Parameters, flattenPrompt } from './localClient'

// Talks to ComfyUI running on your own PC.
//
// ComfyUI makes pictures from a "workflow": boxes (nodes) wired together. Worldkeeper
// builds a small standard one for each picture and sends it:
//
//   load checkpoint → LoRAs (one box each) → prompt + negative prompt → empty picture
//   → KSampler (the drawing) → VAE decode → preview
//
//   POST <address>/prompt                 queue the workflow     → { prompt_id }
//   GET  <address>/history/<prompt_id>    is it done? where is the picture?
//   GET  <address>/view?filename=…        the picture itself
//   GET  <address>/object_info/<Node>     lists: checkpoints, LoRAs, samplers
//   POST <address>/interrupt              stop the picture being drawn
//
// The preview box keeps the picture in ComfyUI's temp folder, so your ComfyUI output
// folder doesn't fill up with Worldkeeper pictures.

export interface ComfyOptions {
  url: string
  /** Checkpoint file name. '' = the first one ComfyUI lists. */
  model: string
  sampler: string
  scheduler: string
  fetch?: typeof fetch
  /** How long to wait between "is it done?" questions. Tests make it short. */
  pollMs?: number
}

type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown> }>

/**
 * Finds the LoRA file ComfyUI knows for a name typed in Worldkeeper: the exact file,
 * the same name with .safetensors, or the same name in any folder. Null if none.
 */
export function findLoraFile(name: string, available: string[]): string | null {
  const want = loraBaseName(name).toLowerCase()
  const base = (f: string) => loraBaseName(f).toLowerCase()
  return (
    available.find((f) => f === name) ??
    available.find((f) => base(f) === want) ??
    available.find((f) => base(f).split('/').pop() === want.split('/').pop()) ??
    null
  )
}

/** The workflow for one picture. Kept separate from the network calls so it can be tested. */
export function buildComfyWorkflow(
  job: NovelAiJob,
  seed: number,
  opts: { model: string; sampler: string; scheduler: string; loras: Array<{ file: string; strength: number }> }
): Workflow {
  const { prompt } = parseLoraTags(flattenPrompt(job))
  const negative = [job.negativePrompt, ...job.characters.map((c) => c.negativePrompt)]
    .map((p) => parseLoraTags(p ?? '').prompt)
    .filter(Boolean)
    .join(', ')
  const flow: Workflow = {
    checkpoint: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: opts.model } }
  }
  // Each LoRA box takes the model and text encoder from the box before it.
  let model: [string, number] = ['checkpoint', 0]
  let clip: [string, number] = ['checkpoint', 1]
  opts.loras.forEach((lora, i) => {
    const id = `lora${i + 1}`
    flow[id] = {
      class_type: 'LoraLoader',
      inputs: { lora_name: lora.file, strength_model: lora.strength, strength_clip: lora.strength, model, clip }
    }
    model = [id, 0]
    clip = [id, 1]
  })
  flow.positive = { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip } }
  flow.negative = { class_type: 'CLIPTextEncode', inputs: { text: negative, clip } }
  flow.latent = { class_type: 'EmptyLatentImage', inputs: { width: job.width, height: job.height, batch_size: 1 } }
  flow.sampler = {
    class_type: 'KSampler',
    inputs: {
      seed,
      steps: job.steps,
      cfg: job.scale,
      sampler_name: opts.sampler,
      scheduler: opts.scheduler,
      denoise: 1,
      model,
      positive: ['positive', 0],
      negative: ['negative', 0],
      latent_image: ['latent', 0]
    }
  }
  flow.decode = { class_type: 'VAEDecode', inputs: { samples: ['sampler', 0], vae: ['checkpoint', 2] } }
  flow.preview = { class_type: 'PreviewImage', inputs: { images: ['decode', 0] } }
  return flow
}

async function reach(url: string, init: RequestInit, doFetch: typeof fetch, signal?: AbortSignal): Promise<Response> {
  try {
    return await doFetch(url, { ...init, signal })
  } catch (error) {
    if (signal?.aborted) throw new Error('Stopped.')
    throw new Error(`Could not reach ComfyUI at ${new URL(url).origin}. Is it running? (${(error as Error).message})`)
  }
}

async function readError(response: Response): Promise<string> {
  let text = ''
  try {
    text = await response.text()
    const json = JSON.parse(text) as { error?: { message?: string; details?: string }; node_errors?: Record<string, { errors?: Array<{ message?: string; details?: string }> }> }
    const nodeErrors = Object.values(json.node_errors ?? {})
      .flatMap((n) => n.errors ?? [])
      .map((e) => [e.message, e.details].filter(Boolean).join(': '))
    text = [json.error?.message, ...nodeErrors].filter(Boolean).join(' · ') || text
  } catch {
    // not JSON
  }
  return `ComfyUI answered with an error (${response.status}). ${text.trim().slice(0, 400)}`.trim()
}

/** One list from ComfyUI's /object_info, e.g. the checkpoints of CheckpointLoaderSimple. */
async function comfyList(base: string, node: string, input: string, doFetch: typeof fetch): Promise<string[]> {
  const response = await reach(`${base}/object_info/${node}`, {}, doFetch)
  if (!response.ok) throw new Error(await readError(response))
  const json = (await response.json()) as Record<string, { input?: { required?: Record<string, unknown> } }>
  const field = json[node]?.input?.required?.[input]
  // Old ComfyUI: [[a, b, c]]. Newer: ["COMBO", { options: [a, b, c] }].
  if (Array.isArray(field) && Array.isArray(field[0])) return field[0].map(String)
  if (Array.isArray(field) && field[1] && typeof field[1] === 'object' && Array.isArray((field[1] as { options?: unknown }).options))
    return ((field[1] as { options: unknown[] }).options).map(String)
  return []
}

/** "Check connection": ComfyUI's checkpoints, LoRAs, samplers and schedulers. */
export async function getComfyInfo(opts: Pick<ComfyOptions, 'url' | 'fetch'>): Promise<LocalImageInfo> {
  const doFetch = opts.fetch ?? fetch
  const base = cleanLocalUrl(opts.url)
  const models = await comfyList(base, 'CheckpointLoaderSimple', 'ckpt_name', doFetch)
  const [loras, samplers, schedulers] = await Promise.all([
    comfyList(base, 'LoraLoader', 'lora_name', doFetch).catch(() => []),
    comfyList(base, 'KSampler', 'sampler_name', doFetch).catch(() => []),
    comfyList(base, 'KSampler', 'scheduler', doFetch).catch(() => [])
  ])
  return { models, samplers, schedulers, loras }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('Stopped.'))
    })
  })

/** Makes one picture with ComfyUI. Returns the PNG file and the seed that was used. */
export async function generateComfyImage(job: NovelAiJob, opts: ComfyOptions & { signal?: AbortSignal }): Promise<{ png: Buffer; seed: number }> {
  const doFetch = opts.fetch ?? fetch
  const base = cleanLocalUrl(opts.url)
  const seed = job.seed ?? randomSeed()
  const signal = opts.signal

  // Which checkpoint, and which LoRA files the prompt's <lora:…> tags mean.
  let model = opts.model.trim()
  if (!model) {
    const models = await comfyList(base, 'CheckpointLoaderSimple', 'ckpt_name', doFetch)
    if (!models.length) throw new Error('ComfyUI has no checkpoints. Put a picture model in ComfyUI\'s models\\checkpoints folder.')
    model = models[0]
  }
  const wanted = parseLoraTags(flattenPrompt(job)).loras
  const loras: Array<{ file: string; strength: number }> = []
  if (wanted.length) {
    const available = await comfyList(base, 'LoraLoader', 'lora_name', doFetch)
    for (const lora of wanted) {
      const file = findLoraFile(lora.name, available)
      if (!file) throw new Error(`ComfyUI has no LoRA called "${lora.name}". Put it in ComfyUI's models\\loras folder, or fix the name in the pictures window.`)
      if (!loras.some((l) => l.file === file)) loras.push({ file, strength: lora.strength })
    }
  }

  const workflow = buildComfyWorkflow(job, seed, { model, sampler: opts.sampler, scheduler: opts.scheduler, loras })
  const queued = await reach(
    `${base}/prompt`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: workflow, client_id: 'worldkeeper' }) },
    doFetch,
    signal
  )
  if (!queued.ok) throw new Error(await readError(queued))
  const { prompt_id: promptId } = (await queued.json()) as { prompt_id?: string }
  if (!promptId) throw new Error('ComfyUI did not accept the picture.')

  // Stop = tell ComfyUI to stop drawing too, so the graphics card is free again.
  const onAbort = () => {
    void doFetch(`${base}/interrupt`, { method: 'POST' }).catch(() => {})
  }
  signal?.addEventListener('abort', onAbort)
  try {
    // Wait for it. A picture takes seconds to minutes, longer if ComfyUI has to load the model first.
    for (;;) {
      await sleep(opts.pollMs ?? 1000, signal)
      const response = await reach(`${base}/history/${encodeURIComponent(promptId)}`, {}, doFetch, signal)
      if (!response.ok) throw new Error(await readError(response))
      const history = (await response.json()) as Record<
        string,
        {
          status?: { status_str?: string; completed?: boolean; messages?: Array<[string, { exception_message?: string }]> }
          outputs?: Record<string, { images?: Array<{ filename: string; subfolder?: string; type?: string }> }>
        }
      >
      const entry = history[promptId]
      if (!entry) continue
      if (entry.status?.status_str === 'error') {
        const why = entry.status.messages?.find(([kind]) => kind === 'execution_error')?.[1]?.exception_message
        throw new Error(`ComfyUI could not make the picture.${why ? ` ${why.trim().slice(0, 300)}` : ''}`)
      }
      const image = entry.outputs?.preview?.images?.[0] ?? Object.values(entry.outputs ?? {}).flatMap((o) => o.images ?? [])[0]
      if (!image) {
        if (entry.status?.completed) throw new Error('ComfyUI finished, but no picture came out.')
        continue
      }
      const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? '', type: image.type ?? 'temp' })
      const file = await reach(`${base}/view?${query}`, {}, doFetch, signal)
      if (!file.ok) throw new Error(await readError(file))
      const png = Buffer.from(await file.arrayBuffer())
      if (!isPng(png)) throw new Error('ComfyUI sent something that is not a PNG picture.')
      // Our own note, in Forge's format, so expression packs can make it again.
      const out = readPngText(png).parameters
        ? png
        : writePngText(png, 'parameters', a1111Parameters(job, seed, { model, sampler: opts.sampler }))
      return { png: out, seed }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
