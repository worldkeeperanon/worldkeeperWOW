import { inflateRawSync } from 'node:zlib'
import { cleanExtras, NOVELAI_TIER_NAMES, novelAiModel, referenceCaption, referencesOf, type NovelAiAccount, type NovelAiJob } from '@shared/novelai'
import { isPng } from './pngMeta'

// Talks to NovelAI's image service.
//
//   POST https://image.novelai.net/ai/generate-image   makes pictures
//   GET  https://image.novelai.net/user/subscription   your plan and Anlas
//
// Both need your persistent API token ("pst-...") as "Authorization: Bearer <token>".
// The token never leaves the main process: the UI can't read it back.
//
// NovelAI answers a picture request with a ZIP file holding image_0.png.

export const NOVELAI_IMAGE_HOST = 'https://image.novelai.net'

/** A seed NovelAI accepts: a whole number from 0 to 4294967295. */
export function randomSeed(): number {
  return Math.floor(Math.random() * 4_294_967_295)
}

/** The JSON body for one picture. Kept separate from the network call so it can be tested. */
export function buildRequest(job: NovelAiJob, seed: number): Record<string, unknown> {
  const model = novelAiModel(job.model)
  const characters = job.characters.filter((c) => c.prompt.trim())
  const charCaptions = characters.map((c) => ({ char_caption: c.prompt, centers: [{ x: c.x, y: c.y }] }))
  const negCharCaptions = characters.map((c) => ({ char_caption: c.negativePrompt, centers: [{ x: c.x, y: c.y }] }))
  const parameters: Record<string, unknown> = {
    params_version: 3,
    width: job.width,
    height: job.height,
    scale: job.scale,
    sampler: job.sampler,
    steps: job.steps,
    n_samples: 1,
    seed,
    // The prompt we send already holds every tag we want, so NovelAI is asked not
    // to add its own quality tags or undesired-content preset on top.
    ucPreset: 0,
    qualityToggle: false,
    autoSmea: false,
    dynamic_thresholding: false,
    controlnet_strength: 1,
    legacy: false,
    add_original_image: true,
    cfg_rescale: job.cfgRescale,
    noise_schedule: job.noiseSchedule,
    legacy_v3_extend: false,
    skip_cfg_above_sigma: null,
    use_coords: job.useCoords,
    legacy_uc: false,
    normalize_reference_strength_multiple: true,
    deliberate_euler_ancestral_bug: false,
    prefer_brownian: true,
    prompt: job.prompt,
    negative_prompt: job.negativePrompt,
    characterPrompts: characters.map((c) => ({
      prompt: c.prompt,
      uc: c.negativePrompt,
      center: { x: c.x, y: c.y },
      enabled: true
    })),
    v4_prompt: {
      caption: { base_caption: job.prompt, char_captions: charCaptions },
      use_coords: job.useCoords,
      use_order: true
    },
    v4_negative_prompt: {
      caption: { base_caption: job.negativePrompt, char_captions: negCharCaptions },
      legacy_uc: false
    }
  }
  // The original picture's fine-tuning switches, when remaking one (expression packs).
  for (const [key, value] of Object.entries(cleanExtras(job.extras))) parameters[key] = value
  const references = referencesOf(job)
  if (references.length) {
    // "Precise Reference": NovelAI looks at the pictures to keep the characters' looks.
    // Each picture has one entry in every one of these lists, in the same order.
    parameters.director_reference_images = references.map((r) => Buffer.from(r.image).toString('base64'))
    parameters.director_reference_descriptions = references.map((r) => ({
      caption: { base_caption: referenceCaption(r, model.family), char_captions: [] },
      legacy_uc: false
    }))
    parameters.director_reference_information_extracted = references.map(() => 1)
    parameters.director_reference_strength_values = references.map((r) => r.strength)
    // "Fidelity" is sent upside down: 0 means full fidelity on V4.5. V5 has no fidelity and wants 0.
    parameters.director_reference_secondary_strength_values = references.map(() => 0)
  }
  return { input: job.prompt, model: model.id, action: 'generate', parameters }
}

/**
 * Finds the first PNG inside a ZIP file. ZIP files list their contents in a
 * "central directory" at the end; each entry says where its file starts and
 * whether it is stored as-is or compressed ("deflate").
 */
export function firstPngFromZip(zip: Buffer): Buffer | null {
  if (isPng(zip)) return zip // some answers are the picture itself
  // The end-of-central-directory record is in the last 64 KB.
  let end = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) return null
  const count = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)
  for (let n = 0; n < count && at + 46 <= zip.length; n++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) return null
    const method = zip.readUInt16LE(at + 10)
    const compressedSize = zip.readUInt32LE(at + 20)
    const nameLength = zip.readUInt16LE(at + 28)
    const extraLength = zip.readUInt16LE(at + 30)
    const commentLength = zip.readUInt16LE(at + 32)
    const localAt = zip.readUInt32LE(at + 42)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + extraLength + commentLength
    if (!/\.png$/i.test(name) || zip.readUInt32LE(localAt) !== 0x04034b50) continue
    const dataAt = localAt + 30 + zip.readUInt16LE(localAt + 26) + zip.readUInt16LE(localAt + 28)
    const body = zip.subarray(dataAt, dataAt + compressedSize)
    const file = method === 0 ? body : method === 8 ? inflateRawSync(body) : null
    if (file && isPng(file)) return Buffer.from(file)
  }
  return null
}

/** Turns NovelAI's error answers into something readable. */
async function describeError(response: Response): Promise<string> {
  let detail = ''
  try {
    const text = await response.text()
    try {
      const json = JSON.parse(text) as { message?: string }
      detail = json.message ?? text
    } catch {
      detail = text
    }
  } catch {
    // no body
  }
  detail = detail.trim().slice(0, 300)
  switch (response.status) {
    case 400:
      return `NovelAI didn't accept the request: ${detail || 'bad request'}.`
    case 401:
      return 'NovelAI did not accept your token. Check it in Settings → NovelAI (it starts with "pst-").'
    case 402:
      return `NovelAI says this needs an active subscription or more Anlas.${detail ? ` (${detail})` : ''}`
    case 429:
      return 'NovelAI is busy or you are making pictures too fast. Wait a moment and try again.'
    default:
      return `NovelAI answered with an error (${response.status}).${detail ? ` ${detail}` : ''}`
  }
}

export interface NovelAiClientOptions {
  token: string
  fetch?: typeof fetch
  host?: string
}

/** Makes one picture. Returns the PNG file and the seed that was used. */
export async function generateImage(
  job: NovelAiJob,
  opts: NovelAiClientOptions & { signal?: AbortSignal }
): Promise<{ png: Buffer; seed: number }> {
  const doFetch = opts.fetch ?? fetch
  const seed = job.seed ?? randomSeed()
  let response: Response
  try {
    response = await doFetch(`${opts.host ?? NOVELAI_IMAGE_HOST}/ai/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.token}`, Accept: 'application/zip, image/png, */*' },
      body: JSON.stringify(buildRequest(job, seed)),
      signal: opts.signal
    })
  } catch (error) {
    if (opts.signal?.aborted) throw new Error('Stopped.')
    throw new Error(`Could not reach NovelAI. Are you online? (${(error as Error).message})`)
  }
  if (!response.ok) throw new Error(await describeError(response))
  const body = Buffer.from(await response.arrayBuffer())
  const png = firstPngFromZip(body)
  if (!png) throw new Error('NovelAI answered, but no picture was found in the answer.')
  return { png, seed }
}

/** Your plan and Anlas, or an error if the token doesn't work. */
export async function getAccount(opts: NovelAiClientOptions): Promise<NovelAiAccount> {
  const doFetch = opts.fetch ?? fetch
  let response: Response
  try {
    response = await doFetch(`${opts.host ?? NOVELAI_IMAGE_HOST}/user/subscription`, {
      headers: { Authorization: `Bearer ${opts.token}` }
    })
  } catch (error) {
    throw new Error(`Could not reach NovelAI. Are you online? (${(error as Error).message})`)
  }
  if (!response.ok) throw new Error(await describeError(response))
  const json = (await response.json()) as {
    tier?: number
    active?: boolean
    trainingStepsLeft?: { fixedTrainingStepsLeft?: number; purchasedTrainingSteps?: number }
  }
  const tier = typeof json.tier === 'number' ? json.tier : 0
  const steps = json.trainingStepsLeft ?? {}
  return {
    tier,
    tierName: NOVELAI_TIER_NAMES[tier] ?? `Tier ${tier}`,
    active: json.active === true,
    anlas: (steps.fixedTrainingStepsLeft ?? 0) + (steps.purchasedTrainingSteps ?? 0)
  }
}
