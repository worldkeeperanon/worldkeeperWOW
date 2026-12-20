import { needsModel } from '@shared/aiServers'
import { helperReplyTokens } from '@shared/types'
import type { ImageOwner, ImageUpload, LocationBackgrounds } from '@shared/types'
import {
  novelAiModel,
  referencesOf,
  cleanExtras,
  MAX_CG_REFERENCES,
  isLocalImages,
  type LocalImageInfo,
  type NovelAiAccount,
  type NovelAiGenerateResult,
  type NovelAiJob,
  type NovelAiReadResult,
  type NovelAiSaveOptions
} from '@shared/novelai'
import { cleanExpressionLabel } from '@shared/expressions'
import type { CompletionRequest, CompletionResult } from '../ai/chatCompletion'
import type { ImageService } from '../images/imageService'
import type { BackgroundRepository } from '../images/backgrounds'
import type { PersonaStore } from '../personas/personaStore'
import type { SettingsStore } from '../settings/settingsStore'
import type { ChatMessage } from '../chat/promptBuilder'
import { cleanTagAnswer } from './tagAnswer'
import { buildCgPrompt, parseCgAnswer, type CgScene } from './cgPrompt'
import { checkImage } from '../images/imageFiles'
import { generateImage, getAccount } from './novelaiClient'
import { generateLocalImage, getLocalInfo } from './localClient'
import { generateComfyImage, getComfyInfo } from './comfyClient'
import { stripLoraTags } from '@shared/lora'
import { readNovelAiInfo } from './pngMeta'

export { cleanTagAnswer }

export interface NovelAiServiceDeps {
  settings: SettingsStore
  images: ImageService
  /** Scene backgrounds of places in the open universe. */
  backgrounds: BackgroundRepository
  personas: PersonaStore
  /** Name and description of a character in the open universe. */
  worldCharacter: (id: string) => { name: string; summary: string } | null
  stream: (req: CompletionRequest) => Promise<CompletionResult>
  /** The newest messages and characters of a chat, for writing a CG prompt. */
  cgScene?: (conversationId: string) => CgScene
  fetch?: typeof fetch
  /** Only for trying the app against a pretend NovelAI server; normally NovelAI's own address. */
  host?: string
}

/**
 * Makes pictures with NovelAI and saves them into a character's (or persona's)
 * gallery. One picture per call: the UI asks for a pack one picture at a time, so
 * it can show progress and stop between pictures.
 */
export class NovelAiService {
  private running: AbortController | null = null
  private tagWriter: AbortController | null = null

  constructor(private readonly deps: NovelAiServiceDeps) {}

  private token(): string {
    const token = this.deps.settings.getNovelAiToken()
    if (!token) throw new Error('Add your NovelAI token in Settings → NovelAI first.')
    return token
  }

  /** True when pictures are made by a program on your own PC (Settings → Pictures). */
  private local(): boolean {
    return isLocalImages(this.deps.settings.get().novelai)
  }

  /** Checks that pictures can be made before anything is spent. Throws a readable error if not. */
  private ready(): void {
    if (!this.local()) this.token()
  }

  /** Makes one picture with whichever picture maker Settings names. */
  private make(job: NovelAiJob, signal: AbortSignal): Promise<{ png: Buffer; seed: number }> {
    const n = this.deps.settings.get().novelai
    if (n.provider === 'comfyui')
      return generateComfyImage(job, {
        url: n.comfyUrl,
        model: n.comfyModel,
        sampler: n.comfySampler,
        scheduler: n.comfyScheduler,
        fetch: this.deps.fetch,
        signal
      })
    if (n.provider === 'local')
      return generateLocalImage(job, { url: n.localUrl, model: n.localModel, sampler: n.localSampler, fetch: this.deps.fetch, signal })
    // NovelAI has no LoRAs: their <lora:…> tags would only confuse it.
    const plain: NovelAiJob = {
      ...job,
      prompt: stripLoraTags(job.prompt),
      characters: job.characters.map((c) => ({ ...c, prompt: stripLoraTags(c.prompt) }))
    }
    return generateImage(plain, { token: this.token(), fetch: this.deps.fetch, host: this.deps.host, signal })
  }

  /** "Check connection" for a picture program on this PC. Also used before the address is saved. */
  localInfo(provider: 'local' | 'comfyui', url?: string): Promise<LocalImageInfo> {
    const n = this.deps.settings.get().novelai
    const typed = typeof url === 'string' && url.trim() ? url : null
    if (provider === 'comfyui') return getComfyInfo({ url: typed ?? n.comfyUrl, fetch: this.deps.fetch })
    return getLocalInfo({ url: typed ?? n.localUrl, fetch: this.deps.fetch })
  }

  /** Your plan and Anlas. Also used by Settings to test a token before it's saved. */
  account(token?: string): Promise<NovelAiAccount> {
    return getAccount({ token: token?.trim() || this.token(), fetch: this.deps.fetch, host: this.deps.host })
  }

  /** Reads the NovelAI settings saved in a picture you dropped in, or one already in the gallery. */
  async readImage(source: { upload: ImageUpload } | { owner: ImageOwner; imageId: string }): Promise<NovelAiReadResult> {
    let data: Uint8Array
    let fileName: string
    if ('upload' in source) {
      checkImage(source.upload.name, source.upload.data)
      data = new Uint8Array(source.upload.data)
      fileName = source.upload.name
    } else {
      ;({ data, fileName } = await this.deps.images.readFile(source.owner, source.imageId))
    }
    return { info: readNovelAiInfo(data), data, fileName }
  }

  /** The name and description a portrait prompt is written from. */
  characterText(owner: ImageOwner): { name: string; description: string } {
    if (owner.where === 'library') {
      const persona = this.deps.personas.get(owner.id)
      if (!persona) throw new Error('That persona no longer exists.')
      return { name: persona.name, description: persona.description }
    }
    const row = this.deps.worldCharacter(owner.id)
    if (!row) throw new Error('That character no longer exists.')
    return { name: row.name, description: row.summary }
  }

  /**
   * Asks your chat AI (e.g. Gemma in KoboldCpp) to turn the character's description
   * into NovelAI tags. The answer only fills the prompt box; nothing is generated
   * until you press Generate.
   */
  async writeTags(owner: ImageOwner): Promise<string | null> {
    const { name, description } = this.characterText(owner)
    if (!description.trim()) throw new Error(`${name} has no description to write tags from yet.`)
    return this.askForTags(buildTagPrompt(name, description))
  }

  /** The same for a place: tags for a background with no people in it. */
  async writeBackgroundTags(locationId: string): Promise<string | null> {
    const { name, description } = this.deps.backgrounds.locationText(locationId)
    if (!description.trim()) throw new Error(`${name} has no description to write tags from yet.`)
    return this.askForTags(buildBackgroundTagPrompt(name, description))
  }

  private async askForTags(messages: ChatMessage[]): Promise<string | null> {
    const answer = await this.askAi(messages, 0.4)
    if (answer === null) return null
    const tags = cleanTagAnswer(answer)
    if (!tags) throw new Error('The AI answered, but no tags could be found in the answer.')
    return tags
  }

  /** Asks your chat AI one question and returns its whole answer, or null if stopped. */
  private async askAi(messages: ChatMessage[], temperature: number): Promise<string | null> {
    if (this.tagWriter) throw new Error('The AI is already writing tags.')
    const { ai } = this.deps.settings.get()
    if (!ai.model && needsModel(ai.preset)) throw new Error('Choose a model in Settings first.')
    const controller = new AbortController()
    this.tagWriter = controller
    const timer = setTimeout(() => controller.abort(), 180_000)
    try {
      const result = await this.deps.stream({
        baseUrl: ai.baseUrl,
        apiKey: this.deps.settings.getApiKey(),
        model: ai.model,
        messages,
        temperature,
        maxTokens: helperReplyTokens(ai, 1 / 2),
        signal: controller.signal,
        onText: () => {}
      })
      return result.stopped ? null : result.text
    } finally {
      clearTimeout(timer)
      this.tagWriter = null
    }
  }

  /**
   * "Ask the AI" in the CG window: reads the newest messages of a chat and the looks
   * of the characters in it, and writes what is happening plus NovelAI tags for it.
   * If you already wrote what is happening, that is kept and only tags are written.
   * Nothing is generated until you press Generate.
   */
  /** Who is in a chat's newest messages, for picking reference portraits. */
  cgSceneNames(conversationId: string): { characters: string[]; player: string } {
    if (!this.deps.cgScene) throw new Error('CGs are not available here.')
    const scene = this.deps.cgScene(conversationId)
    return { characters: scene.characters.map((c) => c.name), player: scene.player.name }
  }

  async writeCgPrompt(conversationId: string, description: string): Promise<{ description: string; tags: string } | null> {
    if (!this.deps.cgScene) throw new Error('CGs are not available here.')
    const typed = typeof description === 'string' ? description.trim().slice(0, 1000) : ''
    const scene = this.deps.cgScene(conversationId)
    if (!scene.lines.length && !typed) throw new Error('Nothing has happened in this chat yet. Write what the CG shows yourself.')
    const answer = await this.askAi(buildCgPrompt(scene, typed), 0.6)
    if (answer === null) return null
    const parsed = parseCgAnswer(answer)
    if (!parsed.tags) throw new Error('The AI answered, but no picture prompt could be found in the answer.')
    return { description: typed || parsed.description, tags: parsed.tags }
  }

  /**
   * Makes one CG picture and hands it back WITHOUT saving it: you look at it first,
   * and only "Use this CG" keeps it (see CgRepository.add).
   */
  async generateCg(job: NovelAiJob): Promise<{ data: Uint8Array; seed: number }> {
    if (this.running) throw new Error('A picture is already being made.')
    checkJob(job, this.local())
    if (referencesOf(job).length > MAX_CG_REFERENCES) throw new Error(`A CG can use at most ${MAX_CG_REFERENCES} reference pictures.`)
    this.ready()
    const controller = new AbortController()
    this.running = controller
    try {
      const { png, seed } = await this.make(job, controller.signal)
      return { data: new Uint8Array(png), seed }
    } finally {
      this.running = null
    }
  }

  /** Makes one background picture of a place and saves it with that place's backgrounds. */
  async generateBackground(
    locationId: string,
    job: NovelAiJob,
    save: { label: string; setMain: boolean }
  ): Promise<{ view: LocationBackgrounds; backgroundId: string; seed: number }> {
    if (this.running) throw new Error('A picture is already being made.')
    checkJob(job, this.local())
    if (referencesOf(job).length) throw new Error('Backgrounds are made without a character reference.')
    this.ready()
    // Make sure the place still exists before spending anything.
    const { name } = this.deps.backgrounds.locationText(locationId)
    const controller = new AbortController()
    this.running = controller
    try {
      const { png, seed } = await this.make(job, controller.signal)
      const slug = name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'place'
      let { view, added } = await this.deps.backgrounds.add(locationId, [{ name: `${this.local() ? 'local' : 'novelai'}-${slug}-${seed}.png`, data: png }], save.label)
      if (!added[0]) throw new Error('The picture was made but could not be saved.')
      if (save.setMain) view = this.deps.backgrounds.setMain(locationId, added[0])
      return { view, backgroundId: added[0], seed }
    } finally {
      this.running = null
    }
  }

  /** Makes one picture and saves it to the owner's gallery. */
  async generate(owner: ImageOwner, job: NovelAiJob, save: NovelAiSaveOptions): Promise<NovelAiGenerateResult> {
    if (this.running) throw new Error('A picture is already being made.')
    checkJob(job, this.local())
    this.ready()
    // Make sure the owner still exists before spending anything.
    const before = new Set(this.deps.images.gallery(owner).images.map((i) => i.id))
    const controller = new AbortController()
    this.running = controller
    try {
      const { png, seed } = await this.make(job, controller.signal)
      const label = cleanExpressionLabel(save.label)
      const fileName = `${this.local() ? 'local' : 'novelai'}-${label ? label.replace(/[^a-z0-9-]+/g, '-') : 'portrait'}-${seed}.png`
      let gallery = await this.deps.images.add(owner, [{ name: fileName, data: png }])
      const added = gallery.images.find((i) => !before.has(i.id))
      if (!added) throw new Error('The picture was made but could not be saved.')
      if (label) gallery = await this.deps.images.setExpression(owner, added.id, label)
      if (typeof save.outfit === 'string' && save.outfit.trim() && this.deps.images.setOutfit)
        gallery = await this.deps.images.setOutfit(owner, added.id, save.outfit)
      if (save.setPortrait) gallery = await this.deps.images.setPortrait(owner, added.id)
      return { gallery, imageId: added.id, seed }
    } finally {
      this.running = null
    }
  }

  /** Stops the picture being made (the Stop button), and any tag writing. */
  stop(): void {
    this.running?.abort()
    this.tagWriter?.abort()
  }
}

/** Refuses jobs with values NovelAI would reject (or that would cost a lot by mistake). */
export function checkJob(job: NovelAiJob, local = false): void {
  const model = novelAiModel(job.model)
  // A local program uses its own model (Settings → Pictures), so the NovelAI model name doesn't matter there.
  if (!local && model.id !== job.model) throw new Error(`Unknown NovelAI model "${job.model}".`)
  if (local && referencesOf(job).length)
    throw new Error('Character references only work with NovelAI. Turn them off to make this picture on your PC.')
  if (typeof job.prompt !== 'string' || !job.prompt.trim()) throw new Error('Write a prompt first.')
  if (job.prompt.length > 8000 || (job.negativePrompt ?? '').length > 8000) throw new Error('The prompt is too long.')
  const whole = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max
  if (!whole(job.width, 64, 2048) || !whole(job.height, 64, 2048) || job.width % 64 || job.height % 64)
    throw new Error('Width and height must be multiples of 64, up to 2048.')
  if (!whole(job.steps, 1, 50)) throw new Error('Steps must be between 1 and 50.')
  if (!Number.isFinite(job.scale) || job.scale < 0 || job.scale > 10) throw new Error('Prompt guidance must be between 0 and 10.')
  if (!Number.isFinite(job.cfgRescale) || job.cfgRescale < 0 || job.cfgRescale > 1) job.cfgRescale = 0
  if (job.seed !== null && !whole(job.seed, 0, 4_294_967_295)) throw new Error('The seed must be a whole number from 0 to 4294967295.')
  if (!Array.isArray(job.characters) || job.characters.length > 6) throw new Error('At most 6 character prompts.')
  if (job.extraReferences !== undefined && !Array.isArray(job.extraReferences)) throw new Error('Unknown reference pictures.')
  if (job.extras !== undefined) job.extras = cleanExtras(job.extras)
  for (const reference of referencesOf(job)) {
    const max = model.family === 'v5' ? 5 : 1
    if (!Number.isFinite(reference.strength) || reference.strength < 0 || reference.strength > max)
      throw new Error(`Reference strength must be between 0 and ${max} for this model.`)
    if (reference.mode !== 'character' && reference.mode !== 'character&style')
      throw new Error('Unknown reference mode.')
    if (reference.sameOutfit !== undefined && typeof reference.sameOutfit !== 'boolean') throw new Error('Unknown outfit choice.')
    checkImage('reference picture', reference.image)
  }
}

export function buildTagPrompt(name: string, description: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content: [
        'You write prompts for NovelAI, an anime-style image generator that understands Danbooru tags.',
        'Turn the character description into ONE line of comma-separated tags describing only how the character LOOKS:',
        'start with the count and gender tag (1girl, 1boy, 1other), then age look, hair colour and style, eye colour, skin, body, clothing, accessories and other visible features.',
        'If the character is from a well-known anime, game or book, you may add their canon name and series as tags, e.g. "character name, series name".',
        'No personality, story, sentences, quality tags, artist names or explanations. Answer with the tag line only.'
      ].join('\n')
    },
    { role: 'user', content: `Character: ${name}\n\nDescription:\n${description.slice(0, 6000)}` }
  ]
}

export function buildBackgroundTagPrompt(name: string, description: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content: [
        'You write prompts for NovelAI, an anime-style image generator that understands Danbooru tags.',
        'Turn the description of a place into ONE line of comma-separated tags for a background picture of that place, with NO people in it:',
        'start with "no humans, scenery", then indoors or outdoors, the kind of place, time of day, weather, lighting, colours, architecture, objects and other visible details.',
        'If the place is from a well-known anime, game or book, you may add the series name as a tag.',
        'No characters, story, sentences, quality tags, artist names or explanations. Answer with the tag line only.'
      ].join('\n')
    },
    { role: 'user', content: `Place: ${name}\n\nDescription:\n${description.slice(0, 6000)}` }
  ]
}
