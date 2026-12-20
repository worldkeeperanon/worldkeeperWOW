// NovelAI image generation: the parts both the main process and the UI need.
//
// NovelAI is a paid service that makes anime-style pictures from a list of tags
// ("1girl, long black hair, red eyes, school uniform"). Worldkeeper talks to it
// with your own persistent API token, so every picture comes from YOUR account and
// uses your plan (free on Opus for normal-sized pictures, otherwise Anlas).
//
// Two things use it:
//  - Generate portrait: a prompt written from the character's description.
//  - Expression pack: a NovelAI picture you already like is made again with the
//    same prompt, seed and settings, and only the expression tags changed.

import { EXPRESSION_PRESETS, normalizeExpression } from './expressions'
import type { GalleryView } from './types'

export interface NovelAiModel {
  id: string
  label: string
  /** 'v5' and 'v4' use different rules for character reference pictures. */
  family: 'v5' | 'v4'
}

/** The models offered. The first one is the default. */
export const NOVELAI_MODELS: readonly NovelAiModel[] = [
  { id: 'nai-diffusion-5-full', label: 'NAI Diffusion V5 Full', family: 'v5' },
  { id: 'nai-diffusion-5-curated', label: 'NAI Diffusion V5 Curated', family: 'v5' },
  { id: 'nai-diffusion-4-5-full', label: 'NAI Diffusion V4.5 Full', family: 'v4' },
  { id: 'nai-diffusion-4-5-curated', label: 'NAI Diffusion V4.5 Curated', family: 'v4' },
  { id: 'nai-diffusion-4-full', label: 'NAI Diffusion V4 Full', family: 'v4' }
]

export const NOVELAI_SAMPLERS: readonly string[] = [
  'k_euler_ancestral',
  'k_euler',
  'k_dpmpp_2s_ancestral',
  'k_dpmpp_2m_sde',
  'k_dpmpp_2m',
  'k_dpmpp_sde'
]

export const NOVELAI_NOISE_SCHEDULES: readonly string[] = ['karras', 'exponential', 'polyexponential']

/** Picture sizes. All of them are about one megapixel, the most an Opus plan makes for free. */
export const NOVELAI_SIZES: ReadonlyArray<{ label: string; width: number; height: number }> = [
  { label: 'Portrait (832 × 1216)', width: 832, height: 1216 },
  { label: 'Square (1024 × 1024)', width: 1024, height: 1024 },
  { label: 'Landscape (1216 × 832)', width: 1216, height: 832 }
]

/**
 * Sizes for scene backgrounds. The first is the default: about 16:9 like most screens,
 * and still under one megapixel, so it is free on an Opus plan at 28 steps or fewer.
 * The last one is sharper on big screens but always costs Anlas.
 */
export const BACKGROUND_SIZES: ReadonlyArray<{ label: string; width: number; height: number }> = [
  { label: 'Wide (1344 × 768)', width: 1344, height: 768 },
  { label: 'Landscape (1216 × 832)', width: 1216, height: 832 },
  { label: 'Large wide (1600 × 896, uses Anlas)', width: 1600, height: 896 }
]

/**
 * Sizes for CGs (big story pictures in visual novel mode). The first is the default:
 * landscape like the screen, and under one megapixel, so free on an Opus plan.
 */
export const CG_SIZES: ReadonlyArray<{ label: string; width: number; height: number }> = [
  { label: 'Landscape (1216 × 832)', width: 1216, height: 832 },
  { label: 'Wide (1344 × 768)', width: 1344, height: 768 },
  { label: 'Portrait (832 × 1216)', width: 832, height: 1216 },
  { label: 'Large wide (1600 × 896, uses Anlas)', width: 1600, height: 896 }
]

/** Style tags added to every CG unless you change them. */
export const DEFAULT_CG_STYLE = 'detailed background, cinematic lighting'

/** Style tags for backgrounds: a place with nobody in it. */
export const DEFAULT_BACKGROUND_STYLE = 'no humans, scenery, wide shot, detailed background'
/** Added to the undesired content for backgrounds, so no one wanders into the picture. */
export const BACKGROUND_NEGATIVE = '1girl, 1boy, people, person, character, crowd, text, signature'

export const DEFAULT_NOVELAI_QUALITY = 'very aesthetic, masterpiece, no text'
export const DEFAULT_NOVELAI_NEGATIVE =
  'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page'
export const DEFAULT_NOVELAI_STYLE = 'portrait, upper body, looking at viewer, simple background'

/** Where KoboldCpp listens by default. Forge and Automatic1111 use http://127.0.0.1:7860. */
export const DEFAULT_LOCAL_IMAGE_URL = 'http://localhost:5001'
/** Samplers almost every local program has. "Check connection" fills in the program's own list. */
export const LOCAL_SAMPLERS: readonly string[] = ['Euler a', 'Euler', 'DPM++ 2M', 'DPM++ 2M SDE', 'DPM++ SDE', 'DDIM']
export const DEFAULT_LOCAL_SAMPLER = 'Euler a'

/** Where ComfyUI listens by default. */
export const DEFAULT_COMFY_URL = 'http://127.0.0.1:8188'
/** ComfyUI's own sampler and scheduler names. "Check connection" fills in its full lists. */
export const COMFY_SAMPLERS: readonly string[] = ['euler_ancestral', 'euler', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_sde', 'dpmpp_2s_ancestral']
export const COMFY_SCHEDULERS: readonly string[] = ['normal', 'karras', 'exponential', 'sgm_uniform', 'simple']
export const DEFAULT_COMFY_SAMPLER = 'euler_ancestral'
export const DEFAULT_COMFY_SCHEDULER = 'normal'

/** What "Check connection" learns from a local picture program. */
export interface LocalImageInfo {
  /** Picture models the program offers. KoboldCpp lists just the one it has loaded. */
  models: string[]
  samplers: string[]
  /** ComfyUI only: its schedulers. */
  schedulers?: string[]
  /** LoRA files the program has, when it can tell (ComfyUI, Forge). */
  loras?: string[]
}

/** True when pictures are made on your own PC (KoboldCpp, Forge, Automatic1111 or ComfyUI) instead of by NovelAI. */
export function isLocalImages(settings: { provider?: string } | null | undefined): boolean {
  return settings?.provider === 'local' || settings?.provider === 'comfyui'
}

/**
 * The address of a local picture program, tidied: no slash at the end, and the
 * "/v1" or "/sdapi/v1" part taken off if you pasted KoboldCpp's chat address.
 */
export function cleanLocalUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/sdapi\/v1$/i, '')
    .replace(/\/v1$/i, '')
    .replace(/\/+$/, '')
}

/** NovelAI's sampler names to the names local programs use, and back. */
const SAMPLER_NAMES: Array<[string, string]> = [
  ['k_euler_ancestral', 'Euler a'],
  ['k_euler', 'Euler'],
  ['k_dpmpp_2m', 'DPM++ 2M'],
  ['k_dpmpp_2m_sde', 'DPM++ 2M SDE'],
  ['k_dpmpp_sde', 'DPM++ SDE'],
  ['k_dpmpp_2s_ancestral', 'DPM++ 2S a']
]
export function novelAiSamplerFromLocal(name: string): string {
  const n = name.trim().toLowerCase().replace(/\s+karras$/, '')
  return SAMPLER_NAMES.find(([, local]) => local.toLowerCase() === n)?.[0] ?? 'k_euler_ancestral'
}

export function novelAiModel(id: string): NovelAiModel {
  return NOVELAI_MODELS.find((m) => m.id === id) ?? NOVELAI_MODELS[0]
}

// ------------------------------------------------------------------ reading a picture's settings

/**
 * What a NovelAI picture remembers about how it was made. NovelAI writes this
 * into the PNG file itself (as text inside the file, and again hidden in the
 * picture's transparency channel), so a picture you downloaded from NovelAI can be
 * made again with the same settings.
 */
export interface NovelAiImageInfo {
  /** The main prompt (tags). */
  prompt: string
  /** The negative prompt ("undesired content"). */
  negativePrompt: string
  /** Per-character prompts (V4 and newer can describe each character separately). */
  characters: NovelAiCharacterPrompt[]
  /** Whether the character positions (x, y) were used. */
  useCoords: boolean
  seed: number | null
  width: number
  height: number
  steps: number
  scale: number
  cfgRescale: number
  sampler: string
  noiseSchedule: string
  /** The model id, when we could tell which model made it. Null = unknown. */
  model: string | null
  /** NovelAI's own name for the model, e.g. "NovelAI Diffusion V4.5 4BDE2A90". */
  source: string
  /**
   * The picture's fine-tuning switches (Variety+, Decrisp and the like), sent again
   * as they were so a remake looks like the original. See SAMPLING_EXTRAS.
   */
  extras?: SamplingExtras
}

export type SamplingExtras = Record<string, number | boolean | string | null>

/**
 * Settings NovelAI saves in a picture that change how it looks, beyond prompt, seed,
 * steps, guidance and sampler. If a remake leaves them out, NovelAI uses its own
 * values, and the picture can come out harsher and crunchier than the original
 * (for example without Variety+, which is "skip_cfg_above_sigma").
 */
export const SAMPLING_EXTRAS: readonly string[] = [
  'skip_cfg_above_sigma',
  'skip_cfg_below_sigma',
  'dynamic_thresholding',
  'dynamic_thresholding_percentile',
  'dynamic_thresholding_mimic_scale',
  'deliberate_euler_ancestral_bug',
  'prefer_brownian',
  'uncond_scale',
  'cfg_sched_eligibility',
  'explike_fine_detail',
  'minimize_sigma_inf',
  'legacy_v3_extend',
  'legacy_uc',
  'autoSmea',
  'sm',
  'sm_dyn'
]

/** Only the known switches, and only plain values. */
export function cleanExtras(raw: unknown): SamplingExtras {
  const out: SamplingExtras = {}
  if (!raw || typeof raw !== 'object') return out
  for (const key of SAMPLING_EXTRAS) {
    const v = (raw as Record<string, unknown>)[key]
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[key] = v
    else if (typeof v === 'string' && v.length <= 64) out[key] = v
  }
  return out
}

export interface NovelAiCharacterPrompt {
  prompt: string
  negativePrompt: string
  /** Position on the picture, 0 to 1. */
  x: number
  y: number
}

/** The model a picture's "Source" text names. Null when it isn't a model we can use. */
export function modelFromSource(source: string): string | null {
  const s = source.toUpperCase()
  if (s.includes('C02D4F98')) return 'nai-diffusion-4-5-curated'
  if (s.includes('4BDE2A90')) return 'nai-diffusion-4-5-full'
  if (s.includes('81E2A1BD')) return 'nai-diffusion-5-full'
  const curated = s.includes('CURATED')
  if (/\bV5\b/.test(s)) return curated ? 'nai-diffusion-5-curated' : 'nai-diffusion-5-full'
  if (/\bV4\.5\b/.test(s)) return curated ? 'nai-diffusion-4-5-curated' : 'nai-diffusion-4-5-full'
  if (/\bV4\b/.test(s)) return 'nai-diffusion-4-full'
  return null
}

// ------------------------------------------------------------------ expressions as tags

/** The tags each expression adds. Expressions you typed yourself use their own name as the tag. */
export const EXPRESSION_TAGS: Record<string, string> = {
  neutral: 'expressionless, closed mouth',
  happy: 'smile, happy',
  laughing: 'laughing, open mouth, closed eyes, :d',
  sad: 'sad, frown, downturned eyes',
  crying: 'crying, tears, sad',
  angry: 'angry, frown, v-shaped eyebrows, clenched teeth',
  surprised: 'surprised, open mouth, wide-eyed',
  scared: 'scared, worried, sweat, open mouth',
  embarrassed: 'embarrassed, blush, nose blush, looking away',
  thinking: 'thinking, pensive, closed mouth, looking up',
  smug: 'smug, smirk, half-closed eyes'
}

export function expressionTags(label: string): string {
  const l = normalizeExpression(label)
  return EXPRESSION_TAGS[l] ?? l
}

/**
 * Tags that describe a face. They are taken out of the original prompt before the
 * new expression goes in, so a smiling picture made "angry" doesn't keep "smile".
 */
const FACE_TAGS = new Set<string>([
  ...Object.values(EXPRESSION_TAGS).flatMap((t) => t.split(',').map((x) => x.trim())),
  ...EXPRESSION_PRESETS.map((p) => p.label),
  'light smile', 'grin', 'evil smile', 'evil grin', 'seductive smile', 'gentle smile', 'closed mouth smile',
  'parted lips', 'teeth', 'open mouth', 'closed mouth', 'pout', 'frown', 'serious', 'annoyed', 'blush',
  'light blush', 'full-face blush', 'tears', 'streaming tears', 'teardrop', ':d', ':o', ':3', ':p', ';d',
  'smirk', 'smug', 'happy', 'sad', 'angry', 'crying', 'laughing', 'surprised', 'scared', 'embarrassed',
  'nervous', 'worried', 'shy', 'expressionless', 'naughty face', 'furrowed brow', 'raised eyebrow',
  'raised eyebrows', 'tongue out', 'fang out', 'wince', 'shaded face', 'crazy eyes', 'excited', 'determined',
  'confused', 'disgust', 'scowl', 'glaring', 'wide-eyed', 'half-closed eyes', 'closed eyes', 'sweat',
  'sweatdrop', 'nose blush', 'v-shaped eyebrows', 'clenched teeth', 'downturned eyes', 'thinking', 'pensive'
])

/** A tag without NovelAI's emphasis marks: "{smile}", "[smile]", "1.2::smile::" all become "smile". */
function bareTag(tag: string): string {
  return tag
    .replace(/^-?\d+(\.\d+)?::/, '')
    .replace(/::$/, '')
    .replace(/[{}[\]]/g, '')
    .trim()
    .toLowerCase()
}

/** Splits a prompt into tags, keeping each tag's own text (emphasis included). */
export function splitTags(prompt: string): string[] {
  return prompt
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
}

/** Takes face tags out of a prompt. Everything else is kept exactly as written. */
export function removeFaceTags(prompt: string): string {
  return splitTags(prompt)
    .filter((t) => !FACE_TAGS.has(bareTag(t)))
    .join(', ')
}

/** Adds tags to the end of a prompt, skipping ones that are already in it. */
export function addTags(prompt: string, tags: string): string {
  const have = new Set(splitTags(prompt).map(bareTag))
  const extra = splitTags(tags).filter((t) => !have.has(bareTag(t)))
  return [...splitTags(prompt), ...extra].join(', ')
}

/** Tags NovelAI's own quality toggle adds at the end of a prompt. New tags go before them. */
const QUALITY_TAGS = new Set(['very aesthetic', 'masterpiece', 'best quality', 'amazing quality', 'great quality', 'good quality', 'no text', 'absurdres', 'highres', 'location', 'aesthetic', 'very displeasing'])

/** Adds tags before the quality tags at the end of a prompt (or at the end if there are none). */
export function insertTags(prompt: string, tags: string): string {
  const all = splitTags(prompt)
  let at = all.length
  while (at > 0 && (QUALITY_TAGS.has(bareTag(all[at - 1])) || /^year \d{4}$/.test(bareTag(all[at - 1])))) at--
  const have = new Set(all.map(bareTag))
  const extra = splitTags(tags).filter((t) => !have.has(bareTag(t)))
  return [...all.slice(0, at), ...extra, ...all.slice(at)].join(', ')
}

/** How much stronger expression tags are made in a pack, so they win over the face in the original picture. */
export const EXPRESSION_EMPHASIS = 1.3

/**
 * The picture's prompts with a new expression. If the picture has character
 * prompts, the expression goes into the first character's prompt (that's who the
 * face belongs to); otherwise into the main prompt. Face tags are removed from both.
 * With `emphasis` above 1 the expression tags are wrapped in NovelAI's weight marks
 * ("1.3::smile, happy::") so they come through more strongly.
 */
export function withExpression(
  info: Pick<NovelAiImageInfo, 'prompt' | 'characters'>,
  tags: string,
  emphasis = 1
): { prompt: string; characters: NovelAiCharacterPrompt[] } {
  const prompt = removeFaceTags(info.prompt)
  const characters = info.characters.map((c) => ({ ...c, prompt: removeFaceTags(c.prompt) }))
  const put = (target: string) => {
    if (emphasis === 1) return insertTags(target, tags)
    const have = new Set(splitTags(target).map(bareTag))
    const extra = splitTags(tags).filter((t) => !have.has(bareTag(t)))
    if (!extra.length) return target
    return insertTags(target, `${emphasis}::${extra.join(', ')} ::`)
  }
  if (characters.length > 0) characters[0] = { ...characters[0], prompt: put(characters[0].prompt) }
  return { prompt: characters.length > 0 ? prompt : put(prompt), characters }
}

// ------------------------------------------------------------------ cost

/**
 * Whether a picture should be free on an Opus plan. NovelAI makes a picture for
 * free on Opus when it is one picture of at most 1024 × 1024 pixels (or the same
 * area), with at most 28 steps and no reference picture. Anything else uses Anlas.
 */
export function freeOnOpus(job: { width: number; height: number; steps: number; reference: boolean }): boolean {
  return job.width * job.height <= 1024 * 1024 && job.steps <= 28 && !job.reference
}

/** Extra Anlas NovelAI charges for each picture that uses a character reference. */
export const REFERENCE_ANLAS = 5

/** What we know about your NovelAI account, for showing before a run. */
export interface NovelAiAccount {
  /** 0 = no plan, 1 = Tablet, 2 = Scroll, 3 = Opus. */
  tier: number
  tierName: string
  active: boolean
  anlas: number
}

export const NOVELAI_TIER_NAMES = ['Free', 'Tablet', 'Scroll', 'Opus']

// ------------------------------------------------------------------ jobs

/** A reference picture sent along to keep the character's look ("Precise Reference"). */
export interface NovelAiReference {
  /** The picture, already fitted to the size NovelAI wants (see referenceCanvas). */
  image: Uint8Array
  /** 'character' copies the character; 'character&style' copies the art style too. */
  mode: 'character' | 'character&style'
  /** How strongly to follow it. 0 to 1 on V4.5; 0 to 5 on V5. */
  strength: number
  /**
   * V5 only: "Prefer same outfit", so the new picture keeps the clothes the
   * reference picture wears. Missing = NovelAI's own default for the mode
   * (off for 'character', on for 'character&style'). V4.5 has no such option.
   */
  sameOutfit?: boolean
}

/**
 * The name NovelAI uses for a reference's kind in its requests. On V5, "Prefer
 * same outfit" changes the name: 'character' + same outfit = 'character_mainoutfit',
 * 'character&style' without it = 'character&style_anyoutfit'.
 */
export function referenceCaption(reference: Pick<NovelAiReference, 'mode' | 'sameOutfit'>, family: 'v5' | 'v4'): string {
  if (family !== 'v5' || reference.sameOutfit === undefined) return reference.mode
  if (reference.mode === 'character') return reference.sameOutfit ? 'character_mainoutfit' : 'character'
  return reference.sameOutfit ? 'character&style' : 'character&style_anyoutfit'
}

/** One picture to make. The main process sends it to NovelAI and saves the result. */
export interface NovelAiJob {
  model: string
  prompt: string
  negativePrompt: string
  characters: NovelAiCharacterPrompt[]
  useCoords: boolean
  width: number
  height: number
  steps: number
  scale: number
  cfgRescale: number
  sampler: string
  noiseSchedule: string
  /** Null = a random seed. */
  seed: number | null
  reference: NovelAiReference | null
  /** More reference pictures (CGs: one per character). NovelAI charges for each one. */
  extraReferences?: NovelAiReference[]
  /** Fine-tuning switches copied from a picture being remade (see SAMPLING_EXTRAS). */
  extras?: SamplingExtras
}

/** The most reference pictures a CG can send at once. */
export const MAX_CG_REFERENCES = 4

/** Every reference picture of a job, main one first. */
export function referencesOf(job: Pick<NovelAiJob, 'reference' | 'extraReferences'>): NovelAiReference[] {
  return [...(job.reference ? [job.reference] : []), ...(job.extraReferences ?? [])]
}

export interface NovelAiSaveOptions {
  /** The expression to tag the new picture with, or '' for a plain gallery picture. */
  label: string
  /** Make the new picture the portrait. */
  setPortrait: boolean
  /** The outfit set to put the new picture in ("pajamas"). Missing or '' = the usual look. */
  outfit?: string
}

/** The size a reference picture must be fitted into, by model family. */
export function referenceCanvas(family: 'v5' | 'v4', width: number, height: number): { width: number; height: number; mode: 'cover' | 'pad' } {
  const ratio = width / Math.max(1, height)
  if (family === 'v4') {
    // V4.5: one of three canvases, the picture fitted inside with black bars.
    const canvases = [
      { width: 1024, height: 1536 },
      { width: 1536, height: 1024 },
      { width: 1472, height: 1472 }
    ]
    const best = canvases.reduce((a, b) =>
      Math.abs(Math.log(b.width / b.height / ratio)) < Math.abs(Math.log(a.width / a.height / ratio)) ? b : a
    )
    return { ...best, mode: 'pad' }
  }
  // V5: about one megapixel in steps of 64 pixels; the picture fills it and the edges are cropped.
  let best = { width: 1024, height: 1024 }
  for (let w = 256; w <= 4096; w += 64) {
    const h = Math.floor((1024 * 1024) / w / 64) * 64
    if (h < 256 || h > 4096) continue
    if (Math.abs(Math.log(w / h / ratio)) < Math.abs(Math.log(best.width / best.height / ratio))) best = { width: w, height: h }
  }
  return { ...best, mode: 'cover' }
}

/** What the UI gets back after reading a picture. */
export interface NovelAiReadResult {
  /** The settings found in it, or null if it has none (not a NovelAI picture, or they were removed). */
  info: NovelAiImageInfo | null
  /** The picture itself, so the UI can show it and prepare it as a reference. */
  data: Uint8Array
  fileName: string
}

export interface NovelAiGenerateResult {
  gallery: GalleryView
  imageId: string
  seed: number
}
