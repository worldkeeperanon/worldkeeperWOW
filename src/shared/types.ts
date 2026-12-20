import type { ReplyLength } from './replyLength'
import type { SamplerSettings } from './samplers'
// Types shared by the main process (back end) and the renderer (UI).
// Keeping them in one place means both sides always agree on the shape of the data.

/** Summary of one universe, as shown in the project library. */
export interface UniverseSummary {
  id: string
  name: string
  description: string
  createdAt: string // ISO 8601 timestamp
  updatedAt: string
  lastOpenedAt: string | null
  /** Size of the universe folder on disk, in bytes. */
  sizeBytes: number
}

/** Contents of universe.json, the configuration file stored in each universe folder. */
export interface UniverseConfig {
  /** Bumped if the layout of universe.json itself ever changes. */
  formatVersion: 1
  id: string
  name: string
  description: string
  createdAt: string
  updatedAt: string
  lastOpenedAt: string | null
  /** Per-universe settings that will grow in later milestones. */
  settings: Record<string, unknown>
}

/** Details about the universe that is currently open. */
export interface OpenUniverseInfo extends UniverseSummary {
  folderPath: string
  databasePath: string
  schemaVersion: number
  /** Row counts for each foundation table, to show the database is alive. */
  tableCounts: Record<string, number>
}

export interface NewUniverseInput {
  name: string
  description: string
}

export interface UpdateUniverseInput {
  id: string
  name: string
  description: string
}

export type ApiPreset = 'koboldcpp' | 'ollama' | 'lmstudio' | 'textgen' | 'openrouter' | 'openai-compatible'

export interface AiConnectionSettings {
  preset: ApiPreset
  baseUrl: string
  model: string
  /** True if an API key has been saved. The key itself never leaves the main process. */
  hasApiKey: boolean
  /** Randomness of replies. 0 = predictable, higher = more creative. */
  temperature: number
  /** Longest reply the AI may write, in tokens (roughly 3/4 of a word each). */
  maxTokens: number
  /** How much text the model can read at once, in tokens. Older messages are left out to fit. */
  contextTokens: number
  /**
   * Longest answer for the AI's helper jobs (Ask the AI for a CG, Write tags with AI,
   * Fill in with AI, Find memories, Story so far summaries). Thinking models (or a
   * chat template that adds thinking) use part of it before the answer starts.
   */
  helperTokens: number
  /** Sampler dials for story replies (see shared/samplers.ts). */
  sampler: SamplerSettings
  /** Stop the narrator when it starts writing your character's lines, and cut such lines out. */
  guardUserLines: boolean
  /** When a reply runs out of room mid-sentence, cut the unfinished sentence off. */
  trimUnfinished: boolean
}

/** The default for helperTokens. */
export const DEFAULT_HELPER_TOKENS = 2048

/**
 * How long a helper job's answer may be: your helper length, but never more than
 * `share` of the context (the rest is needed for what the AI reads).
 */
export function helperReplyTokens(ai: Pick<AiConnectionSettings, 'contextTokens' | 'helperTokens'>, share: number): number {
  const wanted = Number.isFinite(ai.helperTokens) && ai.helperTokens > 0 ? ai.helperTokens : DEFAULT_HELPER_TOKENS
  return Math.max(256, Math.min(wanted, Math.floor(ai.contextTokens * share)))
}

export interface MemorySettings {
  /** Scan chats for memories automatically after every few AI replies. */
  autoScan: boolean
  /** How many new messages trigger an automatic scan. */
  autoScanEvery: number
  /** How the narrator finds memories that fit the scene (see src/main/search). */
  search: MemorySearchMode
  /** For search 'server': the embeddings model to ask for. Empty = the server's default. */
  embeddingModel: string
}

/**
 * How memories are found by meaning:
 *  - local:    the small model built into Worldkeeper (downloaded once, runs on the CPU)
 *  - server:   your AI server's /v1/embeddings (e.g. KoboldCpp with an embeddings model)
 *  - keywords: no meaning search, only matching words
 * Keyword search is always used as well, and as the backup when meaning search fails.
 */
export type MemorySearchMode = 'local' | 'server' | 'keywords'
export const MEMORY_SEARCH_MODES: MemorySearchMode[] = ['local', 'server', 'keywords']

/** One memory the narrator was given for a reply, and why it was picked. */
export interface PickedMemoryInfo {
  id: string
  kind: MemoryKind
  title: string
  /**
   * world: true of the whole world · named: the scene names it · connected: tied to
   * something named · related: fits the scene by meaning or keywords · recent: one of
   * the newest events · other: there was still room · thread: an open story thread
   * (always sent)
   */
  why: 'world' | 'named' | 'connected' | 'related' | 'recent' | 'other' | 'thread'
  /** How well it fits the scene, 0 to 1, if it was scored. */
  score?: number
}

/** The memories the narrator was given for a chat's newest reply. */
export interface MemoryPicksView {
  picks: PickedMemoryInfo[]
  /** Memories left out because there was no more room. */
  dropped: number
  /** 'meaning' = meaning search (plus keywords) was used; 'keywords' = keywords only. */
  method: 'meaning' | 'keywords'
  at: string
}

/** The built-in meaning-search model on this computer. */
export interface LocalModelState {
  status: 'missing' | 'downloading' | 'ready' | 'error'
  /** 0 to 1 while downloading. */
  progress: number
  error: string | null
}

/** What Settings shows about memory search. */
export interface MemorySearchStatus {
  mode: MemorySearchMode
  model: LocalModelState
  /** The last time meaning search failed and keywords were used instead, why. Null when it works. */
  problem: string | null
  /** Memories of the open universe that have a fingerprint, out of total. */
  indexed: number
  total: number
  indexing: boolean
}

/**
 * Automatic context rollover. When the prompt gets close to the model's context
 * size, older messages are summed up in a "Story so far" summary and the prompt is
 * rebuilt. The visible chat is never changed by this.
 */
export interface ContextSettings {
  /** Refresh the context automatically when it gets full. */
  autoRollover: boolean
  /** Start a refresh when the prompt fills this much of the usable context (percent). */
  thresholdPercent: number
  /** Tokens kept free on top of the reply length, because token counts are estimates. */
  safetyMarginTokens: number
  /** How many of the newest messages are always sent in full after a refresh. */
  keepRecentMessages: number
  /** Run Find memories on unread messages before writing the summary. */
  extractBeforeRollover: boolean
}

/** The look of the app. 'midnight' is the original dark theme. */
export type ThemeName = 'midnight' | 'cursed' | 'cursed-dark' | 'neon' | 'sakura' | 'circus'
export const THEME_NAMES: readonly ThemeName[] = ['midnight', 'cursed', 'cursed-dark', 'neon', 'sakura', 'circus']

/** 'classic' = the normal chat list; 'novel' = visual novel mode (stage, portraits, text box). */
export type ChatLayout = 'classic' | 'novel'
export const CHAT_LAYOUTS: readonly ChatLayout[] = ['classic', 'novel']

/** What happens when a reply finishes while you are in another window. */
export type ReplyAlert = 'flash' | 'notification' | 'off'
export const REPLY_ALERTS: readonly ReplyAlert[] = ['flash', 'notification', 'off']

/** Which program makes pictures: NovelAI online, or a picture program on your own PC. */
export type ImageProvider = 'novelai' | 'local' | 'comfyui'
export const IMAGE_PROVIDERS: readonly ImageProvider[] = ['novelai', 'local', 'comfyui']

/** Settings → Pictures: making pictures with NovelAI or a local program (see shared/novelai.ts). */
export interface NovelAiSettings {
  /** Who makes the pictures. Every pictures window uses this choice. */
  provider: ImageProvider
  /** True once a token is saved. The token itself never leaves the main process. */
  hasToken: boolean
  /** Local: address of KoboldCpp, Forge or Automatic1111 (they all speak the "A1111" picture API). */
  localUrl: string
  /** Local: the picture model to use. '' = whatever the program has loaded. */
  localModel: string
  /** Local: the sampler, by the program's own name ("Euler a"). */
  localSampler: string
  /** ComfyUI: its address (http://127.0.0.1:8188 by default). */
  comfyUrl: string
  /** ComfyUI: the checkpoint file to use. '' = the first one ComfyUI lists. */
  comfyModel: string
  /** ComfyUI: sampler and scheduler, by ComfyUI's own names ("euler_ancestral", "karras"). */
  comfySampler: string
  comfyScheduler: string
  model: string
  width: number
  height: number
  steps: number
  /** "Prompt guidance": how closely the picture follows the prompt. */
  scale: number
  sampler: string
  /** Tags added to every portrait prompt, e.g. framing and background. */
  styleTags: string
  /** Quality tags added to the end of every portrait prompt. */
  qualityTags: string
  negativePrompt: string
}

export interface AppSettings {
  ai: AiConnectionSettings
  memory: MemorySettings
  context: ContextSettings
  novelai: NovelAiSettings
  interface: {
    /** Base font size for the UI in pixels. */
    fontSize: number
    /** Reopen the last universe when the app starts. */
    reopenLastUniverse: boolean
    /** Which colour theme to use. */
    theme: ThemeName
    /** How chats are shown: the normal message list, or visual novel mode. */
    chatLayout: ChatLayout
    /** Hide the Chats list next to an open chat, to give the story more room. */
    chatListCollapsed: boolean
    /** Shrink the main menu on the left to just its icons. */
    sidebarCollapsed: boolean
    /**
     * Ask the narrator to tag expressions, like (Mira) [angry], for characters who have
     * expression pictures. When off, expressions are only guessed from the words.
     */
    expressionTags: boolean
    /** Visual novel mode: size of the text box's words, in percent (100 = same as the rest of the app). */
    novelTextSize: number
    /** Visual novel mode: how wide the text box is, in percent of the chat area. */
    novelBoxWidth: number
    /** When a reply finishes while you are in another window: blink the taskbar, show a notification, or nothing. */
    replyAlert: ReplyAlert
    /** Visual novel mode: typewriter speed, 1 (slow) to 10 (instant). */
    novelTextSpeed: number
    /** Visual novel mode: how quickly Auto turns the page, 1 (slow) to 10 (fast). */
    novelAutoSpeed: number
    /** Visual novel mode: rain, snow, petals, embers and fog over the scene. */
    novelWeather: boolean
    /** Underline misspelt words in text boxes (Windows' own spellchecker), with suggestions on right-click. */
    spellcheck: boolean
    /** Read aloud: the Windows voice to use ('' = the system default). */
    readAloudVoice: string
    /** Read aloud: speaking speed, 0.5 to 2 (1 = normal). */
    readAloudRate: number
    /** Visual novel mode: read each new page aloud as it appears. */
    readAloudAuto: boolean
  }
}

/** What the renderer sends when saving settings. apiKey is only included when changed. */
export interface SettingsUpdate {
  ai?: Partial<Omit<AiConnectionSettings, 'hasApiKey'>> & { apiKey?: string | null }
  memory?: Partial<MemorySettings>
  context?: Partial<ContextSettings>
  interface?: Partial<AppSettings['interface']>
  /** token is only included when changed; null or '' removes it. */
  novelai?: Partial<Omit<NovelAiSettings, 'hasToken'>> & { token?: string | null }
}

// ------------------------------------------------------------------ chat (Milestone 2)

/** A character card: who the AI plays. Stored as a row in the universe's characters table. */
export interface CharacterCard {
  id: string
  name: string
  /** Appearance, background: stored in characters.summary. */
  description: string
  personality: string
  scenario: string
  /** The character's first message when a new chat starts. Optional. */
  greeting: string
  /** Sample lines showing how the character talks. Optional. */
  exampleDialogue: string
}

export type CharacterCardInput = Omit<CharacterCard, 'id'> & { id?: string }

/** Who the AI is in a chat. */
export type ChatMode = 'narrator' | 'character'

export interface ConversationSummary {
  id: string
  title: string
  mode: ChatMode
  characterId: string | null
  characterName: string | null
  messageCount: number
  updatedAt: string
  /** When it was moved to Recently deleted, or null if it is not deleted. */
  deletedAt: string | null
}

// ------------------------------------------------------------------ pictures

/**
 * Pictures (portraits, galleries and, later, expressions).
 *
 * A picture belongs to an OWNER:
 *  - 'library': a persona in your library. Files live in %APPDATA%\Worldkeeper\Images.
 *  - 'world': a character in the open universe (for now: your persona copies). Files
 *    live in that universe's own folder, Universes\<id>\images, so a universe stays
 *    self-contained.
 *
 * Every picture has a kind: 'gallery' for a plain picture, 'expression' for one tagged
 * with an expression (its label, such as "angry"). Chats show the expression that
 * fits the moment (see shared/expressions.ts). The portrait is one of the owner's
 * pictures, chosen by a pointer on the owner, and is the face shown when no
 * expression fits.
 */
export type ImageKind = 'gallery' | 'expression'

export interface ImageOwner {
  where: 'library' | 'world'
  /** A library persona id ('library') or a character id in the open universe ('world'). */
  id: string
}

export interface ImageView {
  id: string
  /** Address the UI can put in <img src>: wk-image://... */
  url: string
  kind: ImageKind
  /** The expression ("happy", "battle-ready"). Empty for plain gallery pictures. */
  label: string
  /** The outfit it shows ("uniform", "pajamas"). Empty = the usual look. */
  outfit: string
  /** The name of the file it was added from. */
  fileName: string
  bytes: number
  createdAt: string
  deletedAt: string | null
}

export interface GalleryView {
  /** Pictures that are not deleted, oldest first. */
  images: ImageView[]
  portraitId: string | null
  /** The character's LoRA for local pictures, if one is set. */
  lora?: CharacterLora | null
}

/**
 * A LoRA: a small add-on for a local picture model that teaches it one character's
 * look. Used by ComfyUI and Forge/Automatic1111; NovelAI ignores it.
 */
export interface CharacterLora {
  /** The LoRA's file name in the picture program's loras folder (with or without .safetensors). */
  name: string
  /** How strongly to use it, usually 0.6 to 1. */
  strength: number
  /** Words the LoRA was trained with, added to the prompt ("mira_vale"). */
  trigger: string
}

/** A picture dropped onto the window: its file name and contents. */
export interface ImageUpload {
  name: string
  data: Uint8Array
}

/** What is waiting in the Personas page's Recently deleted list. */
/**
 * A character in the open universe who has a portrait, with every name they go by.
 * Chats use this list to show a portrait beside a character's lines.
 * `expressions` are their pictures tagged with an expression, oldest first.
 */
export interface CharacterPortrait {
  characterId: string
  name: string
  aliases: string[]
  portraitUrl: string
  isPersona: boolean
  /** Pictures tagged with an expression, with the outfit each one shows ('' = the usual look). */
  expressions: Array<{ label: string; url: string; outfit?: string }>
  /** Plain pictures (no expression) marked with an outfit: each outfit's main picture. */
  outfitPictures?: Array<{ outfit: string; url: string }>
  /** The portrait's own outfit ('' = none given). */
  portraitOutfit?: string
  /** Their LoRA for local pictures, if one is set. */
  lora?: CharacterLora | null
}

// ------------------------------------------------------------------ scene backgrounds

/**
 * A wide picture of a place, shown behind the characters in visual novel mode.
 * Every background belongs to one location in World memory; one of them is that
 * place's main background. Files live in the universe's own images folder.
 */
export interface BackgroundView {
  id: string
  url: string
  /** An optional note such as "night". */
  label: string
  fileName: string
  bytes: number
  createdAt: string
  deletedAt: string | null
}

/** One place's backgrounds, for its Backgrounds window. */
export interface LocationBackgrounds {
  locationId: string
  name: string
  /** Not deleted, oldest first. */
  backgrounds: BackgroundView[]
  /** The one shown when the story is at this place. */
  mainId: string | null
  /** In Deleted, newest first. */
  deleted: BackgroundView[]
}

/** A place that has at least one background, for chats. */
export interface ScenePlace {
  locationId: string
  name: string
  /** Its main background. */
  url: string
  backgrounds: Array<{ id: string; url: string; label: string }>
}

/**
 * What a chat shows behind the stage: null = pick automatically from the story,
 * 'none' = no background, otherwise the id of a background you chose.
 */
export type BackgroundPin = string | null

// ------------------------------------------------------------------ CGs

/**
 * A CG: a big picture of one moment in a story, shown over the visual novel stage
 * and kept in the universe's CG gallery.
 */
export interface CgView {
  id: string
  url: string
  /** What happened, in plain words. */
  description: string
  /** The NovelAI tags it was made from. */
  prompt: string
  /** The chat it was made in (null once that chat is deleted forever). */
  conversationId: string | null
  /** That chat's title, if it still exists. */
  conversationTitle: string | null
  messageId: string | null
  width: number
  height: number
  seed: number | null
  createdAt: string
  deletedAt: string | null
}

/** The universe's CG gallery. */
export interface CgGalleryView {
  /** Newest first. */
  cgs: CgView[]
  /** In Recently deleted, newest deletion first. */
  deleted: CgView[]
}

/** A CG to keep: the picture you confirmed and what it shows. */
export interface NewCg {
  data: Uint8Array
  description: string
  prompt: string
  conversationId: string | null
  messageId: string | null
  width: number
  height: number
  seed: number | null
}

/** A deleted picture of a character in the open universe (World memory's Recently deleted). */
export interface DeletedWorldImage {
  characterId: string
  characterName: string
  image: ImageView
}

export interface DeletedPersonaItems {
  personas: LibraryPersona[]
  images: Array<{ owner: ImageOwner; ownerName: string; image: ImageView }>
}

// ------------------------------------------------------------------ personas

/**
 * A character of your own that you play as. Library personas are shared by every
 * universe and live in personas.json in the app's data folder (never in a universe).
 */
export interface LibraryPersona {
  id: string
  name: string
  description: string
  createdAt: string
  updatedAt: string
  /** The library picture used as this persona's portrait, if any. */
  portraitImageId?: string | null
  /** When it was moved to Recently deleted, or missing/null if it is not deleted. */
  deletedAt?: string | null
  /** Filled in for the UI: a wk-image:// address for the portrait, or null. Never saved. */
  portraitUrl?: string | null
}

export interface LibraryPersonaInput {
  id?: string
  name: string
  description: string
}

/**
 * Which persona to play. The first time a library persona is used in a universe,
 * it is COPIED into that universe as a character marked as yours (worldId is that
 * copy). Changing the copy never changes the library persona, and the other way round.
 */
export interface PersonaRef {
  /** The copy in the open universe (a characters row). */
  worldId?: string
  /** A library persona; it is copied into the universe if it is not there yet. */
  libraryId?: string
  /** A character who already lives in this universe; playing them makes them yours. */
  characterId?: string
}

/** One entry in a persona picker: a library persona and/or its copy in the open universe. */
export interface PersonaChoice {
  /** The copy in the open universe, or null if it has not been used there yet. */
  worldId: string | null
  /** The library persona it came from, or null if it no longer exists in the library. */
  libraryId: string | null
  /** For a copy, its name and description in this universe. */
  name: string
  description: string
  /** True when the copy was removed from World memory. */
  removed: boolean
  /** The portrait to show (the copy's own in this universe, else the library one), or null. */
  portraitUrl: string | null
  /**
   * Set when this persona is not in the universe yet but a world character with the same
   * name is (an imported lorebook character, say). Picking it makes that character yours,
   * keeping their pictures and memories, instead of adding a second one. Name and
   * description above are then that character's.
   */
  linksTo?: string
  /**
   * Set for a character who lives in this universe and is not anyone's persona yet
   * ("Characters in this world" in Play as). worldId and libraryId are then null.
   */
  characterId?: string
}

/** New chats are always narrator chats. */
export interface NewConversationInput {
  title: string
  /** The persona you play. Without one, userName and userPersona are just for this chat. */
  persona?: PersonaRef | null
  userName: string
  /** Who you play, so the narrator can describe you correctly. Optional. */
  userPersona: string
  /** The first narrator message. Empty = use the universe's default opening, if any. */
  openingScene: string
}

/**
 * Who you play in one chat. Can be changed at any time.
 * With a persona, userName and userPersona are saved to that persona's copy in this
 * universe (so every chat here that uses it sees the change). Without one, they are
 * saved to this chat only.
 */
export interface PlayerUpdate {
  persona?: PersonaRef | null
  userName: string
  userPersona: string
}

/**
 * The narrator of a universe: one per universe, used by every chat in it.
 * Stored in the universe's own database (table narrator_profile).
 *
 * It has two halves: HOW the story is told (a writing style, genres and your own
 * notes) and WHAT the world is (the World & lore parts, always given in full).
 */
export interface NarratorProfile {
  /** Which ready-made writing style is used (see shared/narratorPresets.ts). */
  presetId: string
  /** Genre & mood picks (ids from NARRATOR_GENRES), up to three; they combine. */
  genreIds: string[]
  /** Your own notes on how to narrate, added on top of the preset. */
  style: string
  /** World & lore: the overview (was "World premise"). */
  premise: string
  /** World & lore: places, era, geography, everyday life. */
  setting: string
  /** World & lore: mood, genre and themes. */
  tone: string
  /** World & lore: how magic, powers, technology or society work; what is possible. */
  rules: string
  /** World & lore: history, legends and the key facts everyone in the world knows. */
  lore: string
  /** Used as the first message of new chats when the chat does not set its own. */
  defaultOpening: string
  /** Give the narrator the approved world memories. */
  useMemories: boolean
}

/** The World & lore parts of the narrator, in the order they are shown and sent. */
export type WorldLoreField = 'premise' | 'setting' | 'tone' | 'rules' | 'lore'

/** A draft of the World & lore parts written by the AI. Only fills the form; never saved by itself. */
export type WorldLoreDraft = Partial<Record<WorldLoreField, string>>

export type MessageRole = 'user' | 'assistant' | 'system' | 'narrator'

/** One message on the branch that is currently shown. */
export interface MessageView {
  id: string
  parentId: string | null
  role: MessageRole
  content: string
  createdAt: string
  /** Set when this message is an edited copy of another. */
  revisionOfId: string | null
  /** Position among messages that share the same parent (1-based), for the ‹ 2/3 › arrows. */
  siblingIndex: number
  siblingCount: number
  /** Ids of all siblings in order, so the UI can step left and right. */
  siblingIds: string[]
  /** Model, settings and whether the reply was stopped early. */
  generation: GenerationMeta | null
  /** For your own messages: who you were playing when you wrote it. */
  speakerName: string | null
  /** For your own messages: that persona's portrait in this universe, if it has one. */
  speakerPortrait: string | null
}

export interface GenerationMeta {
  model?: string
  temperature?: number
  maxTokens?: number
  finishReason?: string | null
  stopped?: boolean
  /** True when this is a hand-edited copy of an AI reply. */
  edited?: boolean
  /** True when this version is an earlier reply that the AI wrote more of (Continue). */
  continued?: boolean
  error?: string
  /**
   * Set on a "Meanwhile..." interlude: a short scene somewhere else that you were not
   * part of. title = where and when ("The Hollow Crown's war room, that night"); focus =
   * what you asked it to be about (empty = the narrator chose).
   */
  interlude?: { title: string; focus: string }
}

export interface ConversationView {
  id: string
  title: string
  mode: ChatMode
  userName: string
  userPersona: string
  /** The persona copy (a character in this universe) you play, or null for a name just for this chat. */
  personaId: string | null
  /** The portrait of the persona you play now, if it has one. */
  personaPortrait: string | null
  /** Only for older one-character chats (mode 'character'). */
  character: CharacterCard | null
  /** Your steering note for the narrator in this chat; sent with every reply. Empty = none. */
  directorNote: string
  /** How long the narrator's replies should be in this chat. */
  replyLength: ReplyLength
  /** The visible branch, oldest first. */
  messages: MessageView[]
}

/** Streamed to the UI while the AI is writing. `text` is the whole reply so far. */
export interface ChatStreamEvent {
  requestId: string
  text: string
}

export interface GenerateRequest {
  /** Chosen by the UI so it can match stream events and press Stop. */
  requestId: string
  conversationId: string
  /** The message the reply answers. For a reroll this is the parent of the old reply. */
  parentId: string
}

/** Continue: the AI writes more of one of its replies. The longer text is saved as a new version. */
export interface ContinueRequest {
  requestId: string
  conversationId: string
  /** The AI reply to continue. */
  messageId: string
}

/** Impersonate: the AI writes your next message for you to edit. Nothing is saved. */
/** Character quick-look: a click on a name in the story (see main/chat/quickLook.ts). */
/** Ask for a "Meanwhile..." interlude after the newest message (or another version of one). */
export interface InterludeRequest {
  requestId: string
  conversationId: string
  /** The message it follows. Null = after the newest message. */
  parentId: string | null
  /** What or who it should be about, in your own words. Empty = the narrator chooses. */
  focus: string
}

// ------------------------------------------------------------------ character diaries

/** One private diary entry a character wrote about the story so far (per chat). */
export interface DiaryEntryView {
  id: string
  characterId: string
  characterName: string
  content: string
  /** The newest message of the story when it was written. */
  upToMessageId: string | null
  createdAt: string
}

/** A character you can read the diary of, in a chat's Diaries window. */
export interface DiaryCharacter {
  characterId: string
  name: string
  portraitUrl: string | null
  /** How many entries they have in this chat. */
  entries: number
  /** True when they have a bond with you in this chat, or the story names them. */
  inStory: boolean
}

export interface DiaryRequest {
  requestId: string
  conversationId: string
  characterId: string
}

// ------------------------------------------------------------------ relationship web

/** The mood of a link in the relationship web, worked out from its words. */
export type WebMood = 'love' | 'family' | 'friend' | 'ally' | 'rival' | 'enemy' | 'neutral'

export interface WebNode {
  id: string
  kind: 'character' | 'faction' | 'you'
  name: string
  summary: string
  portraitUrl: string | null
  isPersona: boolean
}

export interface WebLink {
  /** Stable id: the relationship record's id, or "bond:<characterId>". */
  id: string
  from: string
  to: string
  /** "sister of", "rival of"... or, for a bond, how they feel about you. */
  label: string
  description: string
  mood: WebMood
  /** A bond with you in the chosen chat (not a saved relationship memory). */
  bond?: { trust: number; affection: number; respect: number }
}

export interface RelationshipWebView {
  nodes: WebNode[]
  links: WebLink[]
  /** Chats with bonds, for the "Bonds from" picker. */
  chats: Array<{ id: string; title: string }>
  /** The chat whose bonds are shown, if any. */
  chatId: string | null
}

export interface CharacterQuickLook {
  characterId: string
  name: string
  aliases: string[]
  summary: string
  isPersona: boolean
  portraitUrl: string | null
  /** How they feel about you in this chat, if the bond tracker has anything yet. */
  bond: { trust: number; affection: number; respect: number; feeling: string } | null
}

/** One version of a message, for the versions picker. */
export interface VersionView {
  id: string
  /** 1-based position among the versions. */
  index: number
  content: string
  createdAt: string
  generation: GenerationMeta | null
  /** True if the story already goes on after this version (switching keeps that too). */
  hasReplies: boolean
}

/** A "Previously on…" recap of a chat (see main/chat/recap.ts). */
export interface RecapView {
  text: string
  /** The newest message when it was written. */
  upToMessageId: string
  at: string
}

export interface ImpersonateRequest {
  requestId: string
  conversationId: string
  /** What you already typed, used as the idea to build on (may be empty). */
  hint: string
}

/** A big moment in a chat, saved so you can jump back to it. */
export interface BookmarkView {
  id: string
  conversationId: string
  messageId: string
  /** Your own name for the moment; may be empty. */
  label: string
  createdAt: string
  role: MessageRole
  /** The start of the message, for the list. */
  preview: string
  /** False when the message is on another version of the story (another branch). */
  onScreen: boolean
}

/** A chapter break: the last message of a chapter (see migration 24 and shared/chapters.ts). */
export interface ChapterBreakView {
  id: string
  conversationId: string
  messageId: string
  /** Your name for the chapter that ends here; may be empty. */
  title: string
  /** What happened in the chapter (only for you, never for the narrator); may be empty. */
  summary: string
  createdAt: string
  updatedAt: string
  /** False when the message is on another version of the story (another branch). */
  onScreen: boolean
}

/** What the AI suggested for a chapter: a title and a short summary. */
export interface ChapterSuggestion {
  title: string
  summary: string
}

/** Story book export choices (see main/export). */
export type StoryFormat = 'html' | 'pdf' | 'epub' | 'text'
export interface StoryExportOptions {
  format: StoryFormat
  /** Portraits beside lines, the cast on the title page and CGs (not for text). */
  pictures: boolean
  /** Each chapter's summary under its title in the contents. */
  summaries: boolean
  /** Only this chapter (its number), or null for the whole story. */
  chapter: number | null
}

/** One part of the instructions the AI reads, and its size. */
export interface PromptPart {
  label: string
  tokens: number
}

/** Exactly what the AI would read for its next reply, with sizes (see Prompt preview). */
export interface PromptPreview {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string; tokens: number }>
  /** The parts of the first (system) message. */
  parts: PromptPart[]
  systemTokens: number
  /** Chat messages sent in full, and their size. */
  historyTokens: number
  historySent: number
  /** Messages left out because the context was full (oldest first). */
  historyDropped: number
  /** Messages covered by the Story so far summary instead. */
  summarised: number
  /** The whole prompt (sum of messages). */
  totalTokens: number
  /** Kept free for the reply, and the extra safety margin. */
  replyTokens: number
  safetyMarginTokens: number
  contextTokens: number
  memoriesIncluded: number
  memoriesDropped: number
  /** True when the text in your message box is included as your next message. */
  includesDraft: boolean
}

export interface ConnectionTestResult {
  ok: boolean
  message: string
  models?: string[]
}

export interface AppInfo {
  version: string
  dataFolder: string
  universesFolder: string
}

/** Every IPC call returns this wrapper so errors reach the UI as readable messages. */
export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

// ------------------------------------------------------------------ memory (Milestone 3)

/** The kinds of fact the AI can suggest. Each is saved to a different table. */
export type MemoryKind =
  | 'character'
  | 'location'
  | 'faction'
  | 'relationship'
  | 'event'
  | 'world_state'
  | 'knowledge'
  /** A lore entry (usually from an imported lorebook). Only you can suggest these, by importing. */
  | 'lore'
  /** A story thread: a mystery, promise, goal or threat the story should come back to. */
  | 'thread'
  /** A change in how a character feels about you in one chat (see shared/bonds.ts). */
  | 'bond'
  /** Time passing in one chat: days and time of day (see shared/calendar.ts). */
  | 'time'
  /** A rumour or piece of news people in the world are passing around, from one chat. */
  | 'rumour'

/**
 * A suggestion's fields, all plain text so the review screen can edit them the same way.
 * Which keys exist depends on the kind (see MEMORY_FIELDS in shared/memoryFields.ts).
 */
export type MemoryFields = Record<string, string>

/** One message a suggestion is based on. */
export interface MemorySourceView {
  /** The chat message it came from, or null when it came from an imported file. */
  messageId: string | null
  /** The imported file it came from, if any. */
  importName: string | null
  /** Which import it came from (two imports can share a file name). */
  importId: string | null
  /** The words from the message that support the fact. */
  excerpt: string
  /** False when the AI's quote was not found word for word, so the excerpt is the message start instead. */
  verified: boolean
  /** False when the message has since been deleted. */
  messageExists: boolean
}

/** What a bulk action (approve all, reject all, remove all, restore all) did. */
/** Why Delete forever left a removed memory where it was. */
export type KeptReason = 'pictures' | 'persona' | 'chat' | 'source' | 'not-removed'

export interface DeleteForeverResult {
  done: number
  /** Removed memories that were kept, with why. */
  kept: Array<{ kind: MemoryKind; id: string; reason: KeptReason }>
}

export interface BulkResult {
  done: number
  /** Items that could not be done; they are left as they were. */
  failed: number
  /** The first reason something failed, to show the user. */
  firstError: string | null
}

export interface MemoryProposalView {
  id: string
  kind: MemoryKind
  status: 'pending' | 'approved' | 'rejected' | 'superseded'
  /** What approving would do right now: make a new record, or add to an existing one. */
  action: 'create' | 'update'
  /** The existing record this adds to, when action is 'update'. */
  targetName: string | null
  /** True when approving replaces the existing record's text instead of adding to it (an updated lorebook). */
  replaces: boolean
  /** The fields as they will be saved (your edits if you made any, otherwise the AI's). */
  fields: MemoryFields
  /** The AI's original suggestion, kept even after you edit. */
  originalFields: MemoryFields
  edited: boolean
  /** The AI's short explanation, if it gave one. */
  reasoning: string
  sources: MemorySourceView[]
  conversationId: string | null
  conversationTitle: string | null
  /** Set when the suggestion came from an imported card or lorebook. */
  importName: string | null
  importId: string | null
  /** Things to check before approving, e.g. a name that is not in the world yet. */
  warnings: string[]
  createdAt: string
  reviewedAt: string | null
  reviewNote: string | null
}

/** The result of one "Find memories" run. */
export interface MemoryScanResult {
  scanId: string
  /** Messages the AI read in this run. */
  scannedMessages: number
  /** New messages still left after this run (when they did not all fit). */
  remainingMessages: number
  proposalsCreated: number
  /** Suggestions thrown away because they were malformed or had no source. */
  dropped: number
  /** True if the run was cancelled. */
  cancelled: boolean
}

/** How much of a chat has not been scanned for memories yet. */
export interface MemoryScanStatus {
  conversationId: string
  unscannedMessages: number
  /** True while a scan of this chat is running. */
  running: boolean
  lastScanAt: string | null
}

/** Sent to the UI when a scan starts, finishes or fails (including automatic scans). */
export interface MemoryScanEvent {
  conversationId: string
  state: 'running' | 'done' | 'failed'
  automatic: boolean
  /** The scan is a step of a context refresh, which reports the result itself. */
  duringRefresh?: boolean
  /** Characters of AI answer received so far, while running. */
  progressChars?: number
  result?: MemoryScanResult
  error?: string
}

/** A saved record as shown on the World memory page. */
export interface MemoryRecordView {
  id: string
  kind: MemoryKind
  /** Name or short title. */
  title: string
  /** One line under the title, e.g. "Location · inside Harrowgate". */
  subtitle: string
  /** Main text, e.g. the summary or description. */
  body: string
  /** Extra notes added by later approvals (for characters, locations and factions). */
  notes: string[]
  sources: Array<{
    excerpt: string
    messageId: string | null
    conversationId: string | null
    conversationTitle: string | null
    /** The imported file it came from, if any. */
    importName: string | null
    /** Which import it came from, for the "From" picker on World memory. */
    importId?: string | null
    /** You added or edited it yourself in the world editor. */
    byYou?: boolean
  }>
  /** Words that bring it up in a scene: lore keywords, or a character's other names. */
  keywords?: string[]
  /** True for a character that is one of your personas. */
  isPersona?: boolean
  /** True for a character tagged as an original character (OC). */
  isOriginal?: boolean
  /** Removed tab only: a character with pictures or a place with backgrounds (Delete forever keeps these). */
  hasPictures?: boolean
  /** For characters: the portrait's address, or null when they have none. */
  /** Locations only: the main scene background, if it has one. */
  backgroundUrl?: string | null
  portraitUrl?: string | null
  /** Names this memory is about (e.g. both sides of a relationship), for picking memories by scene. */
  related?: string[]
  /** When it was removed, for memories in the Removed list. */
  removedAt?: string | null
  createdAt: string
  /** For world state: earlier values, newest first. */
  history?: Array<{ value: string; createdAt: string }>
  /** Story threads only: open or resolved, and how it was resolved. */
  thread?: { type: string; status: 'open' | 'resolved'; resolution: string; resolvedAt: string | null; updatedAt: string }
}

export interface WorldMemoryView {
  characters: MemoryRecordView[]
  locations: MemoryRecordView[]
  factions: MemoryRecordView[]
  relationships: MemoryRecordView[]
  events: MemoryRecordView[]
  worldState: MemoryRecordView[]
  knowledge: MemoryRecordView[]
  lore: MemoryRecordView[]
  /** Story threads, open ones first. */
  threads: MemoryRecordView[]
}

// ------------------------------------------------------------------ import (Milestone 4)

/** What the AI should make of one lorebook entry. */
export type ImportEntryKind =
  | 'lore'
  | 'character'
  | 'location'
  | 'faction'
  | 'relationship'
  | 'event'
  | 'world_state'
  | 'knowledge'
  | 'skip'

export interface ImportEntryPreview {
  index: number
  title: string
  keys: string[]
  content: string
  /** False when the entry was switched off in the original lorebook. */
  enabled: boolean
  /** A guess; you choose in the import window. */
  suggestedKind: ImportEntryKind
}

/** The text parts of a character card. Empty strings when the card leaves them out. */
export interface ImportedCard {
  name: string
  description: string
  personality: string
  scenario: string
  firstMessage: string
  systemPrompt: string
}

/** What a file contains, shown before anything is saved. */
export interface ImportPreview {
  /** Identifies this preview when you confirm. */
  token: string
  fileName: string
  format: 'character card' | 'lorebook'
  card: ImportedCard | null
  entries: ImportEntryPreview[]
  /** A guess: cards that bring a lorebook are usually world cards rather than one character. */
  suggestedCardUse: 'world' | 'character'
  /** Files imported into this universe before that still have memories in it. A new import can replace one of them. */
  earlierImports: EarlierImport[]
}

/** A file imported before, which a new version of it can replace. */
export interface EarlierImport {
  id: string
  fileName: string
  importedAt: string
  /** How many saved memories (not removed) came from it. */
  records: number
}

export interface ImportConfirm {
  token: string
  /** 'world' = the text is used for the narrator (done in the window); 'character' = suggest the card as a character. */
  cardUse: 'world' | 'character' | 'skip'
  entries: Array<{ index: number; kind: ImportEntryKind }>
  /**
   * Set to update an earlier import with this new version of the file. Characters,
   * places and groups with the same name get their text replaced on approval (same
   * record, so pictures and backgrounds stay). The old file's lore, relationships,
   * events, world state and knowledge are moved to Removed, because the new file
   * brings its own.
   */
  replacesImportId?: string
}

export interface ImportResult {
  suggestions: number
  /** Memories from the replaced file that were moved to Removed. */
  removed?: number
}

// ------------------------------------------------------------------ world editor

/** One saved version of a memory, for its History list. */
export interface MemoryHistoryEntry {
  /** What happened: saved for the first time, changed, removed, restored, or moved on the Timeline. */
  change: 'create' | 'update' | 'archive' | 'restore' | 'move'
  /** Who did it. 'unknown' is used for entries saved before history was kept. */
  by: 'you' | 'ai' | 'import' | 'app' | 'unknown'
  at: string
  /** The memory as it was after this change. Missing for removes and restores. */
  fields: MemoryFields | null
  /** A one-line description of those fields. */
  title: string
}

// ------------------------------------------------------------------ timeline

/** Where a timeline entry came from (same shape as World memory's sources). */
export type TimelineSource = MemoryRecordView['sources'][number]

/** Something that happened in the story: one current (not replaced, not removed) event. */
export interface TimelineEvent {
  type: 'event'
  id: string
  title: string
  description: string
  /** In-world time as written, e.g. "Third Age, spring". Empty when not known. */
  when: string
  /** The saved place it happened, if any. */
  place: string | null
  /** Saved characters, groups and places that took part. */
  participants: string[]
  /** The chats it is linked to (its own chat, then chats its sources quote). */
  chatIds: string[]
  sources: TimelineSource[]
  /** True when it has been edited (an older version is kept in History). */
  edited: boolean
  /** When it was first saved (the first version, before any edits). */
  createdAt: string
}

/** One value being set or changed in World state. */
export interface TimelineChange {
  type: 'change'
  /** This world_state row. */
  id: string
  /** The newest version of the same fact, for opening its History. */
  currentId: string
  /** "The world", or a character, place or group name. */
  subject: string
  key: string
  value: string
  /** The value just before this one, or null when the fact was first set here. */
  previous: string | null
  /** True when this is still the fact's value now. */
  isCurrent: boolean
  chatIds: string[]
  sources: TimelineSource[]
  createdAt: string
  /** The event this change follows on the timeline, or null when it comes before every event. */
  afterEventId: string | null
}

export type TimelineEntry = TimelineEvent | TimelineChange

export interface TimelineView {
  /** Story order: events by their place in the story, each followed by the world changes that came with it. */
  entries: TimelineEntry[]
  /** Chats that appear on the timeline, for the filter. */
  chats: Array<{ id: string; title: string }>
}

// ------------------------------------------------------------------ context rollover

/** One saved "Story so far" summary. Every version is kept; nothing is overwritten. */
export interface ContextSummaryView {
  id: string
  conversationId: string
  /** The last message this summary covers. Messages after it are sent to the AI in full. */
  cutMessageId: string
  /** 'automatic' and 'manual' were written by the AI; 'edit' is your own edited version. */
  kind: 'automatic' | 'manual' | 'edit'
  summary: string
  /** The summary this one continues from, if any. */
  previousId: string | null
  /** The messages that were newly summed up in this version (oldest first). */
  sourceMessageIds: string[]
  /** How many messages, from the start of the chat, this summary stands in for. */
  coveredMessages: number
  model: string | null
  /** Memory suggestions waiting in Memory review when this summary was written. */
  pendingProposals: number
  createdAt: string
}

export type ContextPhase = 'memories' | 'summary'

/** How full the context is for the branch on screen, and what the AI is given. */
export interface ContextStatus {
  conversationId: string
  /** Estimated tokens the next prompt would need if nothing were trimmed. */
  usedTokens: number
  /** Tokens usable for the prompt: context size minus reply length minus safety margin. */
  budgetTokens: number
  /** usedTokens as a percentage of budgetTokens. */
  percent: number
  /** Part of usedTokens: saved memories and open story threads, picked for the scene. */
  memoryTokens?: number
  /** Part of usedTokens: the chat itself (messages sent in full and Story so far). */
  storyTokens?: number
  thresholdPercent: number
  /** The summary used for the branch on screen, or null. */
  summary: ContextSummaryView | null
  /** Messages on screen that are sent in full (after the summary). */
  messagesSent: number
  /** True while a refresh of this chat is running. */
  running: boolean
  phase: ContextPhase | null
  /** True when enough new messages exist for a refresh (manual or automatic). */
  canRollover: boolean
}

/** Sent to the UI while a refresh runs, and when it finishes or fails. */
export interface ContextEvent {
  conversationId: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  automatic: boolean
  phase?: ContextPhase
  /** Characters of summary written so far. */
  progressChars?: number
  /** A reply is waiting for this refresh to finish. */
  replyWaiting?: boolean
  summary?: ContextSummaryView
  /** Something that went wrong but did not stop the refresh (e.g. the memory scan failed). */
  warning?: string
  error?: string
}

// ---------------------------------------------------------------------------
// Updates (Settings → Updates). Two ways, decided when the app is built:
//   release: the downloadable version gets the newest installer from GitHub Releases.
//   source:  a copy built on your own PC downloads the newest code with git,
//            builds a new installer and runs it.

/** What the installed app knows about itself and where it updates from. */
export interface UpdateStatus {
  channel: 'release' | 'source'
  /** package.json's version when this copy was built, like "0.2.0". */
  version: string
  /** The git commit this copy was built from ('' when unknown). */
  builtCommit: string
  /** The installed copy was built from code with hand-made changes. */
  builtModified: boolean
  builtAt: string
  /** The folder holding Worldkeeper's code, e.g. C:\Code\worldkeeper ('' for release builds). */
  sourceFolder: string
  /** True for the installed app; false when running with npm run dev. */
  installed: boolean
  /** True while Update now is running. */
  busy: boolean
}

export interface UpdateChange {
  hash: string
  title: string
  date: string
}

export interface UpdateCheckResult {
  upToDate: boolean
  latestCommit: string
  /** Newest first. Empty when up to date. */
  changes: UpdateChange[]
  /** True when the installed build's commit isn't in the history (so the list may be incomplete). */
  unknownBase: boolean
  /** True when the installed copy was built from hand-changed code, so Update now is offered even with no new changes. */
  modifiedBuild: boolean
}

export const UPDATE_STEPS = ['Download the newest code', 'Install building blocks', 'Build the installer', 'Install and restart'] as const
export const RELEASE_UPDATE_STEPS = ['Download the new version', 'Install and restart'] as const

export type UpdateEvent =
  | { type: 'step'; step: number }
  | { type: 'log'; line: string }
  | { type: 'done'; restarting: boolean; message: string }
  | { type: 'error'; message: string }

// ------------------------------------------------------------------ bonds (relationship tracker)

/** One step in a bond's history: the scores after it, and what changed and why. */
export interface BondStepView {
  id: string
  trust: number
  affection: number
  respect: number
  feeling: string
  trustChange: number
  affectionChange: number
  respectChange: number
  why: string
  /** You adjusted it yourself, rather than approving the AI's suggestion. */
  byYou: boolean
  createdAt: string
  /** The chat messages this change came from. */
  sources: Array<{ messageId: string | null; excerpt: string }>
}

/** How one character feels about you in one chat. */
export interface BondView {
  characterId: string
  name: string
  portraitUrl: string | null
  trust: number
  affection: number
  respect: number
  feeling: string
  updatedAt: string
  /** Every step, newest first. The first one is the current bond. */
  history: BondStepView[]
}

export interface ChatBondsView {
  conversationId: string
  /** Who the bonds are with: the name you play in this chat. */
  userName: string
  bonds: BondView[]
  /** Bond changes from this chat waiting in Memory review. */
  pendingSuggestions: number
  /** World characters without a bond in this chat yet, for "Add a bond". */
  otherCharacters: Array<{ id: string; name: string }>
}

/** What you type when you adjust a bond yourself. */
export interface BondAdjustment {
  trust: number
  affection: number
  respect: number
  feeling: string
  why: string
}

// ------------------------------------------------------------ checkpoints

/** How a checkpoint was made. */
export type CheckpointKind = 'manual' | 'start' | 'before-rewind' | 'route-tip'

/** How much of the world a checkpoint holds, for the list. */
export interface CheckpointCounts {
  memories: number
  events: number
  openThreads: number
  bonds: number
  messages: number
}

/** One saved moment of a chat and its world. */
export interface CheckpointView {
  id: string
  routeId: string | null
  label: string
  kind: CheckpointKind
  createdAt: string
  /** The last message the chat was showing, shortened. Empty for an empty chat. */
  messageExcerpt: string
  /** Who wrote that message ("Narrator", or your name). */
  messageSpeaker: string
  counts: CheckpointCounts
  hidden: boolean
}

/** A "what if" path through one chat. */
export interface RouteView {
  id: string
  name: string
  current: boolean
  createdAt: string
  /** The checkpoint this route branched from, if any. */
  startedFrom: string | null
  checkpoints: CheckpointView[]
}

/** Everything the chat's Checkpoints window shows. */
export interface ChatCheckpointsView {
  conversationId: string
  routes: RouteView[]
  hiddenCount: number
}

/** One thing a rewind would change. */
export interface RewindChange {
  /** Character, Place, Group, Lore, Story thread, Event, Relationship, Knowledge, World fact, Bond */
  kind: string
  name: string
  /** remove = moved to Removed; restore = brought back from Removed; revert = old wording/values back */
  action: 'remove' | 'restore' | 'revert'
}

/** What going to a checkpoint (or route) would do, shown before you confirm. */
export interface RewindPreview {
  checkpointId: string
  label: string
  changes: RewindChange[]
  /** The message the chat will show afterwards, shortened. */
  chatGoesTo: string
  /** Memories in the checkpoint that were deleted forever since and can't come back. */
  missing: number
}

/** What a rewind did. */
export interface RewindResult {
  changed: number
  /** The automatic checkpoint saved just before, so the rewind can be undone. */
  undoCheckpointId: string
}

// ---------------------------------------------------------------- backups

/**
 * Why a backup was made. Automatic ones are thinned out to the newest few;
 * the others are kept until you delete them yourself.
 */
export type BackupKind = 'auto' | 'manual' | 'before-restore' | 'before-delete'

/** Settings → Backups. Saved in backups.json in the app's data folder. */
export interface BackupSettings {
  /** Back up the open universe by itself (every few minutes when something changed, and when it closes). */
  automatic: boolean
  /** How often to check the open universe for changes, in minutes. */
  everyMinutes: number
  /** How many automatic backups to keep for each universe (and for your personas). */
  keep: number
  /** Where backups go. '' = the default folder inside the app's data folder. */
  folder: string
}

/** One saved backup. */
export interface BackupEntry {
  /** The backup's folder name, e.g. "2026-12-08 14-30-05". */
  id: string
  kind: BackupKind
  createdAt: string
  /** The universe's name when it was backed up ("Your personas" for the persona library). */
  name: string
  /** world.db (or personas.json) plus every picture, in bytes. */
  sizeBytes: number
  pictures: number
}

/** All backups of one universe, or of the persona library (universeId 'library'). */
export interface BackupGroup {
  universeId: string
  name: string
  /** False when the universe was deleted: its backups can still be restored. */
  exists: boolean
  isOpen: boolean
  /** Newest first. */
  backups: BackupEntry[]
}

export interface BackupOverview {
  settings: BackupSettings
  /** The folder in use (the default one when settings.folder is ''). */
  folder: string
  defaultFolder: string
  busy: boolean
  groups: BackupGroup[]
}

export interface BackupRunResult {
  /** Backups made. */
  made: number
  /** Nothing had changed since the last backup, so none was needed. */
  unchanged: number
}

export interface BackupRestoreResult {
  /** The universe that now holds the restored copy (a new one for "Restore as a copy"). */
  universeId: string
  /** The universe is open again and the window should reload to show it. */
  reopened: boolean
}

/** Sent to the window when a backup finishes or fails, so lists can refresh. */
export type BackupEvent =
  | { type: 'done'; universeId: string; kind: BackupKind }
  | { type: 'failed'; universeId: string; kind: BackupKind; message: string }

// ------------------------------------------------------------------ map, calendar, rumours (migration 23)

export interface MapPinView {
  id: string
  locationId: string
  name: string
  /** 0..1 across and down the picture. */
  x: number
  y: number
  /** A map that shows this place up close (clicking the pin opens it), if there is one. */
  innerMapId: string | null
}

export interface MapView {
  id: string
  name: string
  url: string
  width: number
  height: number
  /** The place this map shows, if any (the Tokyo map shows Tokyo). */
  locationId: string | null
  locationName: string | null
  pins: MapPinView[]
}

export interface MapPlace {
  id: string
  name: string
  type: string
  summary: string
  /** The bigger place it is inside. */
  insideId: string | null
  /** Its main background, for the pin's card. */
  backgroundUrl: string | null
}

export interface WorldMapsView {
  maps: MapView[]
  /** Every place in World memory (not removed), for pinning. */
  places: MapPlace[]
}

/** Where a chat's story is now, by the last place it named. */
export interface StoryWhere {
  conversationId: string
  /** The place named last, or null. */
  locationId: string | null
  /** That place and every bigger place it is inside, nearest first. */
  chain: string[]
}

export interface ClockStepView {
  id: string
  day: number
  timeOfDay: string
  daysPassed: number
  why: string
  changedBy: 'ai-approved' | 'user' | 'system'
  createdAt: string
}

/** A chat's date and time. */
export interface ChatClockView {
  conversationId: string
  day: number
  timeOfDay: string
  /** False when the chat has no clock step yet (it is at the calendar's start date). */
  started: boolean
  history: ClockStepView[]
  pendingSuggestions: number
  /** False until the universe's calendar has been set up on the Calendar page. */
  configured: boolean
  /** "Evening, Monday 4 June 2018". */
  label: string
  season: string
  /** Festivals today. */
  festivals: string[]
}

/** Something that happened on a story day (for the Calendar page). */
export interface DayEntry {
  kind: 'event' | 'clock' | 'rumour'
  id: string
  title: string
  detail: string
  conversationId: string | null
  conversationTitle: string | null
}

export interface CalendarView {
  config: import('./calendar').CalendarConfig
  /** Chats with their current clock, newest first, for the chat picker. */
  chats: Array<{ id: string; title: string; day: number; timeOfDay: string; started: boolean }>
  /** Story days that have something on them, by day number. */
  days: Record<number, DayEntry[]>
}

export type RumourTruth = 'true' | 'exaggerated' | 'false' | 'unknown'

export interface RumourView {
  id: string
  conversationId: string | null
  conversationTitle: string | null
  kind: 'rumour' | 'news'
  headline: string
  details: string
  heardAt: string
  truth: RumourTruth
  status: 'active' | 'faded'
  storyDay: number | null
  createdAt: string
}

export interface RumourInput {
  kind: 'rumour' | 'news'
  headline: string
  details: string
  heardAt: string
  truth: RumourTruth
  /** null = told everywhere (every chat). */
  conversationId: string | null
}

export interface RumourBoardView {
  rumours: RumourView[]
  /** Rumour suggestions waiting in Memory review. */
  pending: MemoryProposalView[]
}
