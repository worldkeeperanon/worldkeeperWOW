import { existsSync } from 'node:fs'
import { CHAT_LAYOUTS, REPLY_ALERTS, DEFAULT_HELPER_TOKENS, MEMORY_SEARCH_MODES, THEME_NAMES, IMAGE_PROVIDERS, type ApiPreset, type AppSettings, type SettingsUpdate } from '@shared/types'
import {
  DEFAULT_NOVELAI_NEGATIVE,
  DEFAULT_NOVELAI_QUALITY,
  DEFAULT_NOVELAI_STYLE,
  NOVELAI_MODELS,
  NOVELAI_SAMPLERS,
  DEFAULT_LOCAL_IMAGE_URL,
  DEFAULT_LOCAL_SAMPLER,
  DEFAULT_COMFY_URL,
  DEFAULT_COMFY_SAMPLER,
  DEFAULT_COMFY_SCHEDULER,
  cleanLocalUrl
} from '@shared/novelai'
import { readJson, writeFileAtomic } from '../fileUtils'
import { checkSamplers, DEFAULT_SAMPLERS, type SamplerSettings } from '@shared/samplers'
import { AI_SERVERS } from '@shared/aiServers'

/** Encrypts/decrypts the API key. In the app this uses Windows' built-in protection (DPAPI). */
export interface SecretBox {
  isAvailable(): boolean
  encrypt(plain: string): string // returns base64
  decrypt(encoded: string): string
}

/** What is actually written to settings.json. */
interface StoredSettings {
  ai: {
    preset: AppSettings['ai']['preset']
    baseUrl: string
    model: string
    apiKeyEncrypted: string | null
    temperature: number
    maxTokens: number
    contextTokens: number
    helperTokens: number
    sampler: SamplerSettings
    guardUserLines: boolean
    trimUnfinished: boolean
  }
  memory: AppSettings['memory']
  context: AppSettings['context']
  interface: AppSettings['interface']
  novelai: Omit<AppSettings['novelai'], 'hasToken'> & { tokenEncrypted: string | null }
}

export const DEFAULT_BASE_URLS = Object.fromEntries(
  Object.entries(AI_SERVERS).map(([preset, info]) => [preset, info.url])
) as Record<ApiPreset, string>

const DEFAULTS: StoredSettings = {
  ai: {
    preset: 'koboldcpp',
    baseUrl: DEFAULT_BASE_URLS.koboldcpp,
    model: '',
    apiKeyEncrypted: null,
    temperature: 0.8,
    maxTokens: 350,
    contextTokens: 4096,
    helperTokens: DEFAULT_HELPER_TOKENS,
    sampler: { ...DEFAULT_SAMPLERS },
    guardUserLines: true,
    trimUnfinished: false
  },
  memory: { autoScan: false, autoScanEvery: 10, search: 'local', embeddingModel: '' },
  context: {
    autoRollover: true,
    thresholdPercent: 75,
    safetyMarginTokens: 256,
    keepRecentMessages: 12,
    extractBeforeRollover: true
  },
  interface: { fontSize: 14, reopenLastUniverse: false, theme: 'midnight', chatLayout: 'classic', chatListCollapsed: false, sidebarCollapsed: false, expressionTags: true, novelTextSize: 130, novelBoxWidth: 70, replyAlert: 'flash', novelTextSpeed: 5, novelAutoSpeed: 5, novelWeather: true, spellcheck: true, readAloudVoice: '', readAloudRate: 1, readAloudAuto: false },
  novelai: {
    provider: 'novelai',
    localUrl: DEFAULT_LOCAL_IMAGE_URL,
    localModel: '',
    localSampler: DEFAULT_LOCAL_SAMPLER,
    comfyUrl: DEFAULT_COMFY_URL,
    comfyModel: '',
    comfySampler: DEFAULT_COMFY_SAMPLER,
    comfyScheduler: DEFAULT_COMFY_SCHEDULER,
    tokenEncrypted: null,
    model: NOVELAI_MODELS[0].id,
    width: 832,
    height: 1216,
    steps: 28,
    scale: 5,
    sampler: 'k_euler_ancestral',
    styleTags: DEFAULT_NOVELAI_STYLE,
    qualityTags: DEFAULT_NOVELAI_QUALITY,
    negativePrompt: DEFAULT_NOVELAI_NEGATIVE
  }
}

/**
 * App-wide settings, stored in settings.json in the app's data folder.
 * These are NOT universe data: nothing about any world is ever stored here.
 */
export class SettingsStore {
  private data: StoredSettings = structuredClone(DEFAULTS)
  private lastUniverseId: string | null = null

  constructor(
    private readonly filePath: string,
    private readonly secrets: SecretBox
  ) {}

  async load(): Promise<void> {
    if (!existsSync(this.filePath)) return
    try {
      const raw = await readJson<Partial<StoredSettings> & { lastUniverseId?: string | null }>(
        this.filePath
      )
      // Merge with defaults so settings added in newer versions get sensible values.
      this.data = {
        ai: { ...DEFAULTS.ai, ...raw.ai, sampler: { ...DEFAULTS.ai.sampler, ...raw.ai?.sampler } },
        memory: { ...DEFAULTS.memory, ...raw.memory },
        context: { ...DEFAULTS.context, ...raw.context },
        interface: { ...DEFAULTS.interface, ...raw.interface },
        novelai: { ...DEFAULTS.novelai, ...raw.novelai }
      }
      if (!NOVELAI_MODELS.some((m) => m.id === this.data.novelai.model)) this.data.novelai.model = DEFAULTS.novelai.model
      if (!IMAGE_PROVIDERS.includes(this.data.novelai.provider)) this.data.novelai.provider = DEFAULTS.novelai.provider
      // A theme name we don't know (hand-edited file, or from a newer version) falls back to the default.
      if (!THEME_NAMES.includes(this.data.interface.theme)) this.data.interface.theme = DEFAULTS.interface.theme
      if (!MEMORY_SEARCH_MODES.includes(this.data.memory.search)) this.data.memory.search = DEFAULTS.memory.search
      if (!CHAT_LAYOUTS.includes(this.data.interface.chatLayout)) this.data.interface.chatLayout = DEFAULTS.interface.chatLayout
      if (typeof this.data.interface.chatListCollapsed !== 'boolean') this.data.interface.chatListCollapsed = false
      if (typeof this.data.interface.sidebarCollapsed !== 'boolean') this.data.interface.sidebarCollapsed = false
      try {
        checkSamplers(this.data.ai.sampler)
      } catch {
        this.data.ai.sampler = { ...DEFAULTS.ai.sampler }
      }
      if (!(this.data.ai.preset in AI_SERVERS)) this.data.ai.preset = 'openai-compatible'
      if (typeof this.data.ai.guardUserLines !== 'boolean') this.data.ai.guardUserLines = true
      if (typeof this.data.ai.trimUnfinished !== 'boolean') this.data.ai.trimUnfinished = false
      if (!REPLY_ALERTS.includes(this.data.interface.replyAlert)) this.data.interface.replyAlert = DEFAULTS.interface.replyAlert
      this.lastUniverseId = raw.lastUniverseId ?? null
    } catch (error) {
      console.warn('settings.json could not be read; using defaults.', error)
    }
  }

  get(): AppSettings {
    const { apiKeyEncrypted, ...ai } = this.data.ai
    const { tokenEncrypted, ...novelai } = this.data.novelai
    return {
      novelai: { ...novelai, hasToken: tokenEncrypted !== null },
      ai: { ...ai, sampler: { ...ai.sampler }, hasApiKey: apiKeyEncrypted !== null },
      memory: { ...this.data.memory },
      context: { ...this.data.context },
      interface: { ...this.data.interface }
    }
  }

  /** Only the main process ever sees the decrypted key. */
  getApiKey(): string | null {
    const encrypted = this.data.ai.apiKeyEncrypted
    if (!encrypted) return null
    try {
      return this.secrets.decrypt(encrypted)
    } catch {
      return null
    }
  }

  /** The NovelAI token. Only the main process ever sees it. */
  getNovelAiToken(): string | null {
    const encrypted = this.data.novelai.tokenEncrypted
    if (!encrypted) return null
    try {
      return this.secrets.decrypt(encrypted)
    } catch {
      return null
    }
  }

  getLastUniverseId(): string | null {
    return this.lastUniverseId
  }

  async setLastUniverseId(id: string | null): Promise<void> {
    this.lastUniverseId = id
    await this.save()
  }

  async update(update: SettingsUpdate): Promise<AppSettings> {
    if (update.ai) {
      const { apiKey, ...rest } = update.ai
      if (rest.preset !== undefined && !(rest.preset in AI_SERVERS)) throw new Error(`Unknown server type "${rest.preset}".`)
      checkRange('Temperature', rest.temperature, 0, 2)
      checkRange('Max reply length', rest.maxTokens, 16, 8192)
      checkRange('Context size', rest.contextTokens, 512, 1_000_000)
      checkRange('AI helper length', rest.helperTokens, 256, 16384)
      if ((rest.maxTokens ?? this.data.ai.maxTokens) >= (rest.contextTokens ?? this.data.ai.contextTokens))
        throw new Error('Max reply length must be smaller than the context size.')
      if (rest.sampler) checkSamplers(rest.sampler)
      this.data.ai = { ...this.data.ai, ...rest, sampler: { ...this.data.ai.sampler, ...rest.sampler } }
      if (apiKey !== undefined) {
        if (apiKey === null || apiKey === '') {
          this.data.ai.apiKeyEncrypted = null
        } else {
          if (!this.secrets.isAvailable())
            throw new Error('Secure storage is not available, so the API key cannot be saved.')
          this.data.ai.apiKeyEncrypted = this.secrets.encrypt(apiKey)
        }
      }
    }
    if (update.memory) {
      checkRange('Automatic scan interval', update.memory.autoScanEvery, 2, 200)
      const search = update.memory.search
      if (search !== undefined && !MEMORY_SEARCH_MODES.includes(search)) throw new Error(`Unknown memory search "${search}".`)
      this.data.memory = { ...this.data.memory, ...update.memory }
    }
    if (update.context) {
      checkRange('Refresh threshold', update.context.thresholdPercent, 40, 95)
      checkRange('Safety margin', update.context.safetyMarginTokens, 0, 8192)
      checkRange('Recent messages to keep', update.context.keepRecentMessages, 2, 100)
      this.data.context = { ...this.data.context, ...update.context }
    }
    if (update.interface) {
      const fontSize = update.interface.fontSize
      if (fontSize !== undefined && (fontSize < 12 || fontSize > 20))
        throw new Error('Font size must be between 12 and 20.')
      const alert = update.interface.replyAlert
      if (alert !== undefined && !REPLY_ALERTS.includes(alert)) throw new Error(`Unknown reply alert "${alert}".`)
      const theme = update.interface.theme
      if (theme !== undefined && !THEME_NAMES.includes(theme)) throw new Error(`Unknown theme "${theme}".`)
      checkRange('Visual novel text size', update.interface.novelTextSize, 80, 200)
      checkRange('Visual novel box width', update.interface.novelBoxWidth, 40, 100)
      checkRange('Text speed', update.interface.novelTextSpeed, 1, 10)
      checkRange('Auto speed', update.interface.novelAutoSpeed, 1, 10)
      const layout = update.interface.chatLayout
      if (layout !== undefined && !CHAT_LAYOUTS.includes(layout)) throw new Error(`Unknown chat layout "${layout}".`)
      const collapsed = update.interface.chatListCollapsed
      if (collapsed !== undefined && typeof collapsed !== 'boolean') throw new Error('chatListCollapsed must be true or false.')
      const weather = update.interface.novelWeather
      if (weather !== undefined && typeof weather !== 'boolean') throw new Error('novelWeather must be true or false.')
      for (const key of ['spellcheck', 'readAloudAuto'] as const) {
        const value = update.interface[key]
        if (value !== undefined && typeof value !== 'boolean') throw new Error(`${key} must be true or false.`)
      }
      checkRange('Reading speed', update.interface.readAloudRate, 0.5, 2)
      const voice = update.interface.readAloudVoice
      if (voice !== undefined && (typeof voice !== 'string' || voice.length > 300)) throw new Error('Unknown voice.')
      const sidebar = update.interface.sidebarCollapsed
      if (sidebar !== undefined && typeof sidebar !== 'boolean') throw new Error('sidebarCollapsed must be true or false.')
      this.data.interface = { ...this.data.interface, ...update.interface }
    }
    if (update.novelai) {
      const { token, ...rest } = update.novelai
      if (rest.model !== undefined && !NOVELAI_MODELS.some((m) => m.id === rest.model))
        throw new Error(`Unknown NovelAI model "${rest.model}".`)
      if (rest.sampler !== undefined && !NOVELAI_SAMPLERS.includes(rest.sampler))
        throw new Error(`Unknown sampler "${rest.sampler}".`)
      if (rest.provider !== undefined && !IMAGE_PROVIDERS.includes(rest.provider))
        throw new Error(`Unknown picture maker "${rest.provider}".`)
      for (const [key, fallback, example] of [
        ['localUrl', DEFAULT_LOCAL_IMAGE_URL, 'http://localhost:5001'],
        ['comfyUrl', DEFAULT_COMFY_URL, 'http://127.0.0.1:8188']
      ] as const) {
        const value = rest[key]
        if (value === undefined) continue
        if (typeof value !== 'string') throw new Error('The picture program address must be text.')
        const url = cleanLocalUrl(value) || fallback
        if (!/^https?:\/\/[^\s/]+(\/\S*)?$/i.test(url) || url.length > 300)
          throw new Error(`The picture program address should look like ${example}`)
        rest[key] = url
      }
      for (const [label, value] of [
        ['Picture model', rest.localModel],
        ['Sampler', rest.localSampler],
        ['Picture model', rest.comfyModel],
        ['Sampler', rest.comfySampler],
        ['Scheduler', rest.comfyScheduler]
      ] as const)
        if (value !== undefined && (typeof value !== 'string' || value.length > 300)) throw new Error(`${label} must be short text.`)
      if (rest.localSampler !== undefined && !rest.localSampler.trim()) rest.localSampler = DEFAULT_LOCAL_SAMPLER
      if (rest.comfySampler !== undefined && !rest.comfySampler.trim()) rest.comfySampler = DEFAULT_COMFY_SAMPLER
      if (rest.comfyScheduler !== undefined && !rest.comfyScheduler.trim()) rest.comfyScheduler = DEFAULT_COMFY_SCHEDULER
      checkRange('Picture width', rest.width, 64, 2048)
      checkRange('Picture height', rest.height, 64, 2048)
      checkRange('Steps', rest.steps, 1, 50)
      checkRange('Prompt guidance', rest.scale, 0, 10)
      for (const [label, value] of [['Style tags', rest.styleTags], ['Quality tags', rest.qualityTags], ['Negative prompt', rest.negativePrompt]] as const)
        if (value !== undefined && (typeof value !== 'string' || value.length > 4000)) throw new Error(`${label} must be text of at most 4000 characters.`)
      this.data.novelai = { ...this.data.novelai, ...rest }
      if (token !== undefined) {
        const clean = (token ?? '').trim()
        if (!clean) this.data.novelai.tokenEncrypted = null
        else {
          if (!this.secrets.isAvailable())
            throw new Error('Secure storage is not available, so the NovelAI token cannot be saved.')
          this.data.novelai.tokenEncrypted = this.secrets.encrypt(clean)
        }
      }
    }
    await this.save()
    return this.get()
  }

  private async save(): Promise<void> {
    await writeFileAtomic(
      this.filePath,
      JSON.stringify({ ...this.data, lastUniverseId: this.lastUniverseId }, null, 2)
    )
  }
}

function checkRange(label: string, value: number | undefined, min: number, max: number): void {
  if (value === undefined) return
  if (!Number.isFinite(value) || value < min || value > max)
    throw new Error(`${label} must be between ${min} and ${max}.`)
}
