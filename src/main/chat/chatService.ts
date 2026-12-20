import { helperReplyTokens } from '@shared/types'
import type {
  ChapterSuggestion,
  ContextSummaryView,
  ContinueRequest,
  ConversationView,
  GenerateRequest,
  ImpersonateRequest,
  InterludeRequest,
  DiaryRequest,
  DiaryEntryView,
  PromptPreview,
  MemoryPicksView,
  NarratorProfile,
  WorldLoreDraft
} from '@shared/types'
import type { MemorySearch } from '../search/memorySearch'
import type { UniverseManager } from '../universes/universeManager'
import type { SettingsStore } from '../settings/settingsStore'
import { streamChatCompletion, type CompletionRequest, type CompletionResult } from '../ai/chatCompletion'
import { ChatRepository } from './chatRepository'
import {
  buildNarratorPrompt,
  buildPrompt,
  cleanImpersonation,
  continueInstruction,
  estimateTokens,
  impersonateInstruction,
  joinContinuation,
  looksCutOff,
  withDirectorNote,
  directorNoteText,
  withInstruction,
  type BuiltPrompt,
  type ChatMessage
} from './promptBuilder'
import { MemoryRepository } from '../memory/memoryRepository'
import { ContextRepository } from '../context/contextRepository'
import { BondRepository } from '../bonds/bondRepository'
import { ClockRepository } from '../world/clockRepository'
import { RumourRepository, rumourSection } from '../world/rumourRepository'
import { buildDraftPrompt, fieldsToDraft, parseDraft } from './worldLoreDraft'
import { choicesInstruction, parseChoices } from './choices'
import { interludeInstruction, parseInterlude } from './interludes'
import { cleanDiary, diaryInstruction } from './diaries'
import { DiaryRepository } from '../diaries/diaryRepository'
import { ChapterRepository } from '../chapters/chapterRepository'
import { chapterInstruction, chapterScript, chapterSystemPrompt, parseChapterSuggestion } from '../chapters/chapterWriter'
import { chaptersOf, startsNewChapter } from '@shared/chapters'
import { SpotlightRepository } from './spotlight'
import { castHint, localCast } from './castHint'
import type { SpotlightView } from '@shared/spotlight'
import { cleanRecap, parseSavedRecap, recapInstruction, type SavedRecap } from './recap'
import { replyLengthInstruction, replyLengthTokens, type ReplyLength } from '@shared/replyLength'
import { cutUserLines, samplerFields, trimUnfinished, userStopSequences } from '@shared/samplers'

type StreamFn = (req: CompletionRequest) => Promise<CompletionResult>

/** A prompt ready to send, and what went into it. */
export interface PreparedPrompt {
  prompt: BuiltPrompt & { memoryPicks?: MemoryPicksView['picks']; memoriesDropped?: number }
  /** How the memories were found. */
  searchMethod: MemoryPicksView['method']
  /** The "Story so far" summary used, if the context was refreshed on this branch. */
  summary: ContextSummaryView | null
  /** Position of the summary's last message on the branch (-1 = no summary). */
  cutIndex: number
  /** How many messages of the branch exist (up to the message being answered). */
  branchLength: number
  /** Tokens usable for the prompt: context size minus reply length minus safety margin. */
  budgetTokens: number
  /** Room for the reply (the chat's Short / Normal / Long setting applied). */
  replyTokens: number
}

/** Adds the reply length line (Short / Long) at the end of the prompt. */
function withReplyLength<P extends BuiltPrompt>(prompt: P, line: string | null): P {
  if (!line) return prompt
  return {
    ...prompt,
    messages: withInstruction(prompt.messages, line),
    parts: [...prompt.parts, { label: 'Reply length', tokens: Math.ceil((line.length + 2) / 3.5) }]
  }
}

/**
 * The spotlight's note goes at the end of the prompt, with your newest message, like the
 * director's note. Deep in the instructions a local model (Gemma, Mistral...) skipped it
 * even when you pressed "Bring back next reply"; at the end it is followed.
 */
export function spotlightText(note: string): string {
  return `[Out of character, for your next reply. ${note.trim()}]`
}

function withSpotlight<P extends BuiltPrompt>(prompt: P, note: string | null): P {
  if (!note) return prompt
  const text = spotlightText(note)
  return {
    ...prompt,
    messages: withInstruction(prompt.messages, text),
    parts: [...prompt.parts, { label: 'Spotlight', tokens: Math.ceil((text.length + 2) / 3.5) }]
  }
}

/** The cast hint goes at the end of the prompt too, in the same out-of-character note form. */
function withCastHint<P extends BuiltPrompt>(prompt: P, note: string | null): P {
  if (!note) return prompt
  const text = spotlightText(note)
  return {
    ...prompt,
    messages: withInstruction(prompt.messages, text),
    parts: [...prompt.parts, { label: 'Who could turn up', tokens: Math.ceil((text.length + 2) / 3.5) }]
  }
}

/**
 * Removes a heading the AI put at the very top of a reply, such as "***" and
 * "# Chapter 3: The Archives" (Gemma does this when a new chapter opens). Chapters are
 * the app's own breaks, so in the story such a line only shows up as stray symbols.
 */
export function withoutChapterHeading(text: string): string {
  return text.replace(/^\s*(?:(?:[*\-_]\s*){3,}|#{1,6}[^\n]*|\*\*\s*chapter\b[^\n]*\*\*|chapter\s+[\w-]+\s*[:.\-–—][^\n]{0,80})\s*(?:\n\s*|$)(?:(?:(?:[*\-_]\s*){3,}|#{1,6}[^\n]*|\*\*\s*chapter\b[^\n]*\*\*)\s*(?:\n\s*|$))*/i, '')
}

/** The one-off line that tells the narrator a new chapter has begun. */
export function newChapterText(number: number): string {
  return `[Out of character: the user has just ended the previous chapter. Your reply opens Chapter ${number}. Begin it like the first page of a new book chapter: set the scene afresh (where, when, the mood). A short time skip is fine if it fits, but follow what the user wrote. Do not write a chapter heading, number or title yourself: the app adds it.]`
}

/** Adds the "a new chapter begins" line, and its part for Prompt preview. */
function withNewChapter<P extends BuiltPrompt>(prompt: P, number: number | null): P {
  if (!number) return prompt
  const text = newChapterText(number)
  return {
    ...prompt,
    messages: withInstruction(prompt.messages, text),
    parts: [...prompt.parts, { label: 'New chapter', tokens: Math.ceil((text.length + 2) / 3.5) }]
  }
}

/**
 * Runs AI replies: builds the prompt, streams the answer, then saves it.
 *
 * Isolation guard: a reply can take a while. If the user closes or switches
 * universe while the AI is still writing, the reply is cancelled and is never
 * saved, so it can never end up in the wrong universe's database.
 */
export class ChatService {
  readonly repo: ChatRepository
  readonly context: ContextRepository
  readonly bonds: BondRepository
  readonly diaries: DiaryRepository
  readonly chapters: ChapterRepository
  readonly spotlight: SpotlightRepository
  private readonly memory: MemoryRepository
  private readonly active = new Map<string, { controller: AbortController; conversationId: string }>()

  /**
   * Called before each reply's prompt is built. The context rollover uses it to make
   * a reply wait while a refresh of the same chat is finishing. Set by the app at start-up.
   */
  beforeGenerate: (conversationId: string) => Promise<void> = async () => {}

  /** Finds memories that fit the scene by meaning (see search/memorySearch.ts). Set by the app at start-up. */
  search: MemorySearch | null = null

  /**
   * Characters in the open universe with expression pictures, so the narrator can be asked
   * to tag them. Set by the app at start-up (it reads the images table).
   */
  expressionCast: () => Array<{ name: string; labels: string[] }> = () => []
  /** Who has outfit sets, so the narrator can tag a change of clothes (see shared/outfits.ts). Set by the main process. */
  outfitCast: () => Array<{ name: string; outfits: string[] }> = () => []

  /** Which memories the narrator was given for the newest reply in each chat. Not saved to disk. */
  private picks = new Map<string, MemoryPicksView & { universeId: string }>()

  constructor(
    private readonly universes: UniverseManager,
    private readonly settings: SettingsStore,
    private readonly stream: StreamFn = streamChatCompletion
  ) {
    this.repo = new ChatRepository(() => universes.requireOpenDatabase())
    this.memory = new MemoryRepository(() => universes.requireOpenDatabase())
    this.context = new ContextRepository(() => universes.requireOpenDatabase())
    this.bonds = new BondRepository(() => universes.requireOpenDatabase())
    this.diaries = new DiaryRepository(() => universes.requireOpenDatabase())
    this.chapters = new ChapterRepository(() => universes.requireOpenDatabase())
    this.spotlight = new SpotlightRepository(() => universes.requireOpenDatabase())
  }

  /** The character spotlight for a chat, counted along the branch you are looking at. */
  spotlightFor(conversationId: string): SpotlightView {
    const messages = this.repo.getConversation(conversationId).messages.filter((m) => m.role !== 'system').map((m) => m.content)
    return this.spotlight.view(conversationId, messages)
  }

  /** The "who could these people be" note for the next reply, or null. Never blocks a reply. */
  private castNote(
    conversation: { personaId?: string | null; userName: string; userPersona: string; directorNote?: string },
    history: Array<{ role: string; content: string }>
  ): string | null {
    try {
      const last = history.at(-1)
      if (!last || last.role !== 'user') return null
      const cast = this.memory
        .worldMemory()
        .characters.filter((c) => c.id !== conversation.personaId && !c.isPersona)
        .map((c) => ({ name: c.title, summary: c.body, aliases: c.keywords }))
      // The director's note counts like your message: "two students come down the corridor"
      // there is just as unnamed (a note like that brought the same two famous characters every time).
      const asked = [last.content, conversation.directorNote?.trim() ?? ''].filter(Boolean).join('\n')
      return castHint(asked, cast, { name: conversation.userName, persona: conversation.userPersona }, history.map((m) => m.content))
    } catch (error) {
      console.warn('Could not work out the cast hint:', error)
      return null
    }
  }

  /** The spotlight's note for the next reply, or null. A problem here never blocks a reply. */
  private spotlightNote(conversationId: string, messages: string[]): string | null {
    try {
      return this.spotlight.view(conversationId, messages).note
    } catch (error) {
      console.warn('Could not work out the spotlight:', error)
      return null
    }
  }

  /** "Bring back" requests the new reply answered are done. Never stops a reply from saving. */
  private spotlightAfterReply(conversationId: string, text: string): void {
    try {
      this.spotlight.afterReply(conversationId, text)
    } catch (error) {
      console.warn('Could not update the spotlight:', error)
    }
  }

  /**
   * Builds the prompt for a reply to `parentId` (null = the start of the chat).
   *
   * If the context was refreshed on this branch, the AI gets the "Story so far"
   * summary plus only the messages AFTER it. The messages before it are still in the
   * chat and the database; they just are not sent again.
   */
  async preparePrompt(
    conversationId: string,
    parentId: string | null,
    pending?: string,
    /** Helper jobs (choices, recaps, Impersonate) leave out the reply length line. */
    opts: { helper?: boolean } = {}
  ): Promise<PreparedPrompt> {
    const conversation = this.repo.getConversation(conversationId)
    const { ai, context, interface: ui } = this.settings.get()
    const saved = parentId ? this.repo.historyUpTo(conversationId, parentId) : []
    // `pending` is a message you have typed but not sent yet (Prompt preview shows it).
    const fullHistory = pending?.trim() ? [...saved, { id: '', role: 'user' as const, content: pending.trim() }] : saved
    const active = this.context.activeFor(conversationId, fullHistory.map((m) => m.id))
    const cutIndex = active?.cutIndex ?? -1
    const history = fullHistory.slice(cutIndex + 1)
    const continuity = active?.summary.summary ?? null
    // The safety margin is extra room left free, because token counts are only estimates.
    // The director's note goes at the end of the prompt, so its room is kept free too.
    const note = conversation.directorNote.trim()
    // Right after you end a chapter, the next story reply is asked to open the new one.
    const newChapter = opts.helper ? null : startsNewChapter(fullHistory, this.chapters.breaks(conversationId))
    const length: ReplyLength = opts.helper ? 'normal' : conversation.replyLength
    const lengthLine = replyLengthInstruction(length)
    // Helper jobs (recaps, choices...) don't need the nudge, and character chats have no cast.
    const spotlight =
      opts.helper || conversation.mode !== 'narrator' ? null : this.spotlightNote(conversationId, fullHistory.map((m) => m.content))
    // You mentioned people without naming them ("a couple of other students"): a few
    // fitting characters are suggested at the end of the prompt (see castHint.ts).
    const castNote = opts.helper || conversation.mode !== 'narrator' ? null : this.castNote(conversation, fullHistory)
    const replyTokens = replyLengthTokens(length, ai.maxTokens, ai.contextTokens)
    const room =
      replyTokens +
      (castNote ? estimateTokens(spotlightText(castNote)) : 0) +
      context.safetyMarginTokens +
      (note ? estimateTokens(directorNoteText(note)) : 0) +
      (newChapter ? estimateTokens(newChapterText(newChapter)) : 0) +
      (lengthLine ? estimateTokens(lengthLine) : 0) +
      (spotlight ? estimateTokens(spotlightText(spotlight)) : 0)
    let prompt: PreparedPrompt['prompt']
    let searchMethod: MemoryPicksView['method'] = 'keywords'
    if (conversation.mode === 'narrator') {
      const universe = await this.universes.describeOpen()
      const narrator = this.repo.getNarrator()
      const all = narrator.useMemories ? this.memory.worldMemory() : null
      // Your persona is described once, in its own "played by the user" section. Sending
      // their character entry again as a memory costs room and reads like one more NPC.
      const memory = all && conversation.personaId
        ? { ...all, characters: all.characters.filter((c) => c.id !== conversation.personaId) }
        : all
      // Meaning + keyword search over the newest messages. It never fails: at worst
      // it falls back to keywords.
      const found = memory && this.search ? await this.search.relevance(memory, history.map((m) => m.content)) : null
      prompt = buildNarratorPrompt({
        universeName: universe.name,
        universeDescription: universe.description,
        narrator,
        userName: conversation.userName,
        userPersona: conversation.userPersona,
        memory,
        history,
        contextTokens: ai.contextTokens,
        maxTokens: room,
        continuity,
        relevance: found?.scores,
        expressions: ui.expressionTags ? this.expressionCast() : [],
        bonds: this.bonds.forPrompt(conversationId),
        clock: new ClockRepository(() => this.universes.requireOpenDatabase()).promptSection(conversationId),
        rumours: rumourSection(new RumourRepository(() => this.universes.requireOpenDatabase()).forPrompt(conversationId)),
        outfits: this.outfitCast(),
        // Your own persona is never listed: the narrator does not play you.
        originals: this.memory.originalCast().filter((c) => c.id !== conversation.personaId),
        localCanon: memory
          ? localCast(
              memory.characters
                .filter((c) => c.id !== conversation.personaId && !c.isPersona)
                .map((c) => ({ name: c.title, summary: c.body, isOriginal: c.isOriginal })),
              { name: conversation.userName, persona: conversation.userPersona }
            )
          : []
      })
      searchMethod = found?.method ?? 'keywords'
    } else {
      if (!conversation.character) throw new Error('This chat has no character for the AI to play.')
      prompt = buildPrompt({
        character: conversation.character,
        userName: conversation.userName,
        history,
        contextTokens: ai.contextTokens,
        maxTokens: room,
        continuity
      })
    }
    return {
      prompt: withReplyLength(
        withCastHint(withSpotlight(withNewChapter(withDirectorNote(prompt, note), newChapter), spotlight), castNote),
        lengthLine
      ),
      searchMethod,
      summary: active?.summary ?? null,
      cutIndex,
      branchLength: fullHistory.length,
      budgetTokens: Math.max(1, ai.contextTokens - replyTokens - context.safetyMarginTokens),
      replyTokens
    }
  }

  /**
   * Writes an AI reply to `parentId` and saves it as a new message. If replies to
   * that message already exist, this one becomes another version beside them (a reroll).
   */
  async generate(req: GenerateRequest, onText: (text: string) => void): Promise<ConversationView> {
    const universeId = this.universes.openUniverseId
    const conversation = this.repo.getConversation(req.conversationId)
    if (conversation.mode === 'character' && !conversation.character)
      throw new Error('This chat has no character for the AI to play.')

    const ai = this.settings.get().ai
    if (!ai.model && ai.preset === 'openai-compatible')
      throw new Error('Choose a model in Settings first.')

    const user = conversation.userName
    const replyTokens = replyLengthTokens(conversation.replyLength, ai.maxTokens, ai.contextTokens)
    const result = await this.runStream(
      req.requestId,
      req.conversationId,
      replyTokens,
      (text) => onText(this.tidyReply(text, user, false, false)),
      async () => {
        const { prompt, searchMethod } = await this.preparePrompt(req.conversationId, req.parentId)
        this.rememberPicks(req.conversationId, universeId, prompt, searchMethod)
        return prompt.messages
      },
      user
    )
    if (!result) return this.repo.getConversation(req.conversationId)

    // The universe was closed or switched while the AI was writing: drop the reply.
    if (this.universes.openUniverseId !== universeId) {
      throw new Error('The universe was closed before the reply finished, so it was not saved.')
    }

    const text = this.tidyReply(result.text, user, result.finishReason === 'length', true).trim()
    if (!text) {
      if (result.stopped) return this.repo.getConversation(req.conversationId)
      throw new Error('The AI sent back an empty reply. Try again, or check the model in Settings.')
    }
    this.repo.addMessage(req.conversationId, req.parentId, 'assistant', text, {
      model: ai.model || undefined,
      temperature: ai.temperature,
      maxTokens: ai.maxTokens,
      finishReason: result.finishReason,
      ...(result.stopped ? { stopped: true } : {})
    })
    this.spotlightAfterReply(req.conversationId, text)
    return this.repo.getConversation(req.conversationId)
  }

  /**
   * Continue: the AI writes more of one of its replies. The old reply plus the new
   * text is saved as a new version beside it, so the shorter one is still there
   * (‹ › arrows). Streamed text is the whole longer reply.
   */
  async continueReply(req: ContinueRequest, onText: (text: string) => void): Promise<ConversationView> {
    const universeId = this.universes.openUniverseId
    const conversation = this.repo.getConversation(req.conversationId)
    const original = this.repo.historyUpTo(req.conversationId, req.messageId).at(-1)
    if (!original || original.role !== 'assistant') throw new Error('Only AI replies can be continued.')
    if (conversation.mode === 'character' && !conversation.character)
      throw new Error('This chat has no character for the AI to play.')
    const ai = this.settings.get().ai
    if (!ai.model && ai.preset === 'openai-compatible') throw new Error('Choose a model in Settings first.')
    const narrated = conversation.mode === 'narrator'
    const meta = conversation.messages.find((m) => m.id === req.messageId)?.generation ?? null
    const cutOff = meta?.stopped === true || meta?.finishReason === 'length' || looksCutOff(original.content)

    const result = await this.runStream(
      req.requestId,
      req.conversationId,
      replyLengthTokens(conversation.replyLength, ai.maxTokens, ai.contextTokens),
      (more) => onText(joinContinuation(original.content, this.tidyReply(more, conversation.userName, false, false), narrated)),
      async () => {
        const { prompt, searchMethod } = await this.preparePrompt(req.conversationId, req.messageId)
        this.rememberPicks(req.conversationId, universeId, prompt, searchMethod)
        return withInstruction(prompt.messages, continueInstruction(conversation.userName, narrated, cutOff))
      },
      conversation.userName
    )
    if (!result) return this.repo.getConversation(req.conversationId)
    if (this.universes.openUniverseId !== universeId)
      throw new Error('The universe was closed before the reply finished, so it was not saved.')
    const added = this.tidyReply(result.text, conversation.userName, result.finishReason === 'length', true).trim()
    if (!added) {
      if (result.stopped) return this.repo.getConversation(req.conversationId)
      throw new Error('The AI had nothing to add. Try again, or reroll the reply.')
    }
    const parentId = this.repo.parentOf(req.conversationId, req.messageId)
    this.repo.addMessage(
      req.conversationId,
      parentId,
      'assistant',
      joinContinuation(original.content, added, narrated),
      {
        model: ai.model || undefined,
        temperature: ai.temperature,
        maxTokens: ai.maxTokens,
        finishReason: result.finishReason,
        continued: true,
        ...(result.stopped ? { stopped: true } : {})
      },
      req.messageId
    )
    return this.repo.getConversation(req.conversationId)
  }

  /**
   * Impersonate: the AI writes your next message, building on what you typed if
   * anything. It only goes into your message box; nothing is saved or sent.
   * Returns null if it was stopped before writing anything.
   */
  async impersonate(req: ImpersonateRequest, onText: (text: string) => void): Promise<string | null> {
    const conversation = this.repo.getConversation(req.conversationId)
    const ai = this.settings.get().ai
    if (!ai.model && ai.preset === 'openai-compatible') throw new Error('Choose a model in Settings first.')
    const user = conversation.userName
    const lastId = conversation.messages.at(-1)?.id ?? null
    const result = await this.runStream(
      req.requestId,
      req.conversationId,
      ai.maxTokens,
      (text) => onText(cleanImpersonation(text, user)),
      async () => {
        const { prompt } = await this.preparePrompt(req.conversationId, lastId, undefined, { helper: true })
        return withInstruction(prompt.messages, impersonateInstruction(user, req.hint))
      }
    )
    if (!result) return null
    const text = cleanImpersonation(result.text, user)
    if (!text && !result.stopped) throw new Error('The AI sent back an empty message. Try again.')
    return text || null
  }

  /**
   * "Meanwhile...": the narrator writes a short scene somewhere else that you are not
   * part of, saved as a narrator message after `parentId` (or the newest message).
   * If that message already has replies, it becomes another version beside them.
   * Streamed text is the scene without its "Meanwhile: where and when" title line.
   */
  async writeInterlude(req: InterludeRequest, onText: (text: string) => void): Promise<ConversationView> {
    const universeId = this.universes.openUniverseId
    const conversation = this.repo.getConversation(req.conversationId)
    if (conversation.mode !== 'narrator') throw new Error('Interludes are only for narrator chats.')
    const ai = this.settings.get().ai
    if (!ai.model && ai.preset === 'openai-compatible') throw new Error('Choose a model in Settings first.')
    const parentId = req.parentId ?? conversation.messages.at(-1)?.id ?? null
    if (!parentId) throw new Error('Start the story first: an interlude needs something to happen elsewhere.')
    const user = conversation.userName
    const focus = String(req.focus ?? '').trim().slice(0, 500)
    const result = await this.runStream(
      req.requestId,
      req.conversationId,
      Math.max(ai.maxTokens, helperReplyTokens(ai, 1 / 4)),
      (text) => onText(this.tidyReply(parseInterlude(text, false).content, user, false, false)),
      async () => {
        const { prompt } = await this.preparePrompt(req.conversationId, parentId, undefined, { helper: true })
        return withInstruction(prompt.messages, interludeInstruction(user, focus))
      },
      user
    )
    if (!result) return this.repo.getConversation(req.conversationId)
    if (this.universes.openUniverseId !== universeId)
      throw new Error('The universe was closed before the interlude finished, so it was not saved.')
    const parsed = parseInterlude(result.text, true)
    const text = this.tidyReply(parsed.content, user, result.finishReason === 'length', true).trim()
    if (!text) {
      if (result.stopped) return this.repo.getConversation(req.conversationId)
      throw new Error('The AI sent back an empty interlude. Try again.')
    }
    this.repo.addMessage(req.conversationId, parentId, 'assistant', text, {
      model: ai.model || undefined,
      temperature: ai.temperature,
      maxTokens: ai.maxTokens,
      finishReason: result.finishReason,
      ...(result.stopped ? { stopped: true } : {}),
      interlude: { title: parsed.title, focus }
    })
    return this.repo.getConversation(req.conversationId)
  }

  /**
   * Character diaries: the character writes a private journal entry about the story
   * so far, in their own voice, using what they know and how they feel about you. It
   * is saved with the chat but never becomes part of the story. Null if stopped.
   */
  async writeDiary(req: DiaryRequest, onText: (text: string) => void): Promise<DiaryEntryView | null> {
    const universeId = this.universes.openUniverseId
    const conversation = this.repo.getConversation(req.conversationId)
    const ai = this.settings.get().ai
    if (!ai.model && ai.preset === 'openai-compatible') throw new Error('Choose a model in Settings first.')
    const last = conversation.messages.at(-1)
    if (!last) throw new Error('There is no story to write about yet.')
    const who = this.diaries.characterInfo(req.characterId, req.conversationId)
    if (!who) throw new Error('That character is not in this world any more.')
    const previous = this.diaries.latestFor(req.conversationId, req.characterId)
    const result = await this.runStream(
      req.requestId,
      req.conversationId,
      Math.max(ai.maxTokens, helperReplyTokens(ai, 1 / 4)),
      (text) => onText(cleanDiary(text, who.name)),
      async () => {
        const { prompt } = await this.preparePrompt(req.conversationId, last.id, undefined, { helper: true })
        return withInstruction(
          prompt.messages,
          diaryInstruction({ ...who, userName: conversation.userName, previous: previous?.content ?? null })
        )
      }
    )
    if (!result || result.stopped) return null
    if (this.universes.openUniverseId !== universeId) throw new Error('The universe was closed before the diary entry was finished.')
    const text = cleanDiary(result.text, who.name)
    if (!text) throw new Error('The AI sent back an empty diary entry. Try again.')
    return this.diaries.add(req.conversationId, req.characterId, last.id, text)
  }

  /**
   * VN choices: the AI suggests a few things you could do or say next. Nothing is
   * saved or sent. Returns an empty list if it was stopped.
   */
  async suggestChoices(req: { requestId: string; conversationId: string }): Promise<string[]> {
    const conversation = this.repo.getConversation(req.conversationId)
    const ai = this.settings.get().ai
    if (!ai.model && ai.preset === 'openai-compatible') throw new Error('Choose a model in Settings first.')
    const user = conversation.userName
    const lastId = conversation.messages.at(-1)?.id ?? null
    const result = await this.runStream(
      req.requestId,
      req.conversationId,
      // A thinking model needs room before the list starts, like the other helper jobs.
      helperReplyTokens(ai, 1 / 4),
      () => {},
      async () => {
        const { prompt } = await this.preparePrompt(req.conversationId, lastId, undefined, { helper: true })
        return withInstruction(prompt.messages, choicesInstruction(user))
      }
    )
    if (!result || result.stopped) return []
    const choices = parseChoices(result.text, user)
    if (!choices.length) throw new Error('The AI did not send back a list of choices. Try again.')
    return choices
  }

  /** The saved "Previously on…" recap of a chat, if there is one. */
  savedRecap(conversationId: string): SavedRecap | null {
    return parseSavedRecap(this.repo.getRecap(conversationId))
  }

  /**
   * "Previously on…": the AI writes a short recap of the story up to the newest
   * message. It is saved with the chat but never added to the story. Null if stopped.
   */
  async writeRecap(req: { requestId: string; conversationId: string }): Promise<SavedRecap | null> {
    const universeId = this.universes.openUniverseId
    const conversation = this.repo.getConversation(req.conversationId)
    const ai = this.settings.get().ai
    if (!ai.model && ai.preset === 'openai-compatible') throw new Error('Choose a model in Settings first.')
    const last = conversation.messages.at(-1)
    if (!last) throw new Error('There is no story to recap yet.')
    const result = await this.runStream(
      req.requestId,
      req.conversationId,
      helperReplyTokens(ai, 1 / 4),
      () => {},
      async () => {
        const { prompt } = await this.preparePrompt(req.conversationId, last.id, undefined, { helper: true })
        const { chapters } = chaptersOf(conversation.messages, this.chapters.breaks(req.conversationId))
        const current = chapters.length > 1 || chapters[0]?.ended ? chapters.at(-1) : undefined
        return withInstruction(prompt.messages, recapInstruction(conversation.userName, current))
      }
    )
    if (!result || result.stopped) return null
    if (this.universes.openUniverseId !== universeId) throw new Error('The universe was closed before the recap was finished.')
    const text = cleanRecap(result.text)
    if (!text) throw new Error('The AI sent back an empty recap. Try again.')
    const recap: SavedRecap = { text, upToMessageId: last.id, at: new Date().toISOString() }
    this.repo.setRecap(req.conversationId, JSON.stringify(recap))
    return recap
  }

  /**
   * Chapters: the AI suggests a title and summary for the chapter that ends at
   * `endMessageId` (an existing break, or the one you are about to add). It reads only
   * that chapter. Nothing is saved here: the chapter window shows the suggestion first.
   */
  async suggestChapter(req: { requestId: string; conversationId: string; endMessageId: string }): Promise<ChapterSuggestion | null> {
    const conversation = this.repo.getConversation(req.conversationId)
    const { ai } = this.settings.get()
    if (!ai.model && ai.preset === 'openai-compatible') throw new Error('Choose a model in Settings first.')
    const end = conversation.messages.findIndex((m) => m.id === req.endMessageId)
    if (end < 0) throw new Error('That message is not on the version of the story on screen.')
    const upTo = conversation.messages.slice(0, end + 1)
    const breaks = this.chapters.breaks(req.conversationId).filter((b) => b.messageId !== req.endMessageId)
    const { chapters } = chaptersOf(upTo, breaks)
    const chapter = chapters.at(-1)
    if (!chapter) throw new Error('This chapter has no messages yet.')
    const first = upTo.findIndex((m) => m.id === chapter.firstMessageId)
    const universe = await this.universes.describeOpen()
    const replyTokens = helperReplyTokens(ai, 1 / 4)
    // Room for the chapter: the context minus the answer and a margin, ~3.5 characters a token.
    const maxChars = Math.max(2000, Math.floor((ai.contextTokens - replyTokens - 400) * 3.2))
    const script = chapterScript(upTo.slice(first), conversation.userName, maxChars)
    const result = await this.runStream(req.requestId, req.conversationId, replyTokens, () => {}, async () => [
      { role: 'system', content: chapterSystemPrompt() },
      {
        role: 'user',
        content: `CHAPTER ${chapter.number}${script.cut ? ' (shortened)' : ''}\n\n${script.text}\n\n---\n${chapterInstruction(conversation.userName, chapter.number, universe.name)}`
      }
    ])
    if (!result || result.stopped) return null
    const suggestion = parseChapterSuggestion(result.text)
    if (!suggestion || (!suggestion.title && !suggestion.summary)) throw new Error('The AI did not send back a title or summary. Try again.')
    return suggestion
  }

  /**
   * Prompt preview: exactly what the AI would read for its next reply, with sizes.
   * `draft` is what you have typed but not sent; it is included as your next message.
   */
  async previewPrompt(conversationId: string, draft = ''): Promise<PromptPreview> {
    const view = this.repo.getConversation(conversationId)
    const { ai, context } = this.settings.get()
    const leaf = view.messages.at(-1)?.id ?? null
    const prepared = await this.preparePrompt(conversationId, leaf, draft)
    const { prompt } = prepared
    const messages = prompt.messages.map((m: ChatMessage) => ({ ...m, tokens: estimateTokens(m.content) }))
    const systemTokens = messages[0]?.role === 'system' ? messages[0].tokens : 0
    const historyTokens = messages.reduce((n, m) => n + m.tokens, 0) - systemTokens
    const narrated = prompt as typeof prompt & { memoriesIncluded?: number; memoriesDropped?: number }
    return {
      messages,
      parts: prompt.parts,
      systemTokens,
      historyTokens,
      historySent: messages.length - (systemTokens ? 1 : 0),
      historyDropped: prompt.droppedMessages,
      summarised: prepared.cutIndex + 1,
      totalTokens: systemTokens + historyTokens,
      replyTokens: prepared.replyTokens,
      safetyMarginTokens: context.safetyMarginTokens,
      contextTokens: ai.contextTokens,
      memoriesIncluded: narrated.memoriesIncluded ?? 0,
      memoriesDropped: narrated.memoriesDropped ?? 0,
      includesDraft: draft.trim().length > 0
    }
  }

  /**
   * The shared part of every streamed answer: registers it so Stop works, waits for a
   * context refresh of the chat, checks the universe is still open, then streams.
   * Returns null if it was stopped before it started.
   */
  private async runStream(
    requestId: string,
    conversationId: string,
    maxTokens: number,
    onText: (text: string) => void,
    build: () => Promise<ChatMessage[]>,
    /** For story replies: your name, so the reply stops if the AI starts writing your lines. */
    guardFor?: string
  ): Promise<CompletionResult | null> {
    const universeId = this.universes.openUniverseId
    const ai = this.settings.get().ai
    // Registered before waiting, so Stop works while a context refresh finishes.
    const controller = new AbortController()
    this.active.set(requestId, { controller, conversationId })
    try {
      // Nothing starts while this chat's context is being refreshed: it waits for the
      // refresh (or for you to press Skip), then uses the new summary.
      await this.beforeGenerate(conversationId)
      if (controller.signal.aborted) return null
      if (this.universes.openUniverseId !== universeId) throw new Error('The universe was closed before the reply started.')
      const messages = await build()
      return await this.stream({
        baseUrl: ai.baseUrl,
        apiKey: this.settings.getApiKey(),
        model: ai.model,
        messages,
        temperature: ai.temperature,
        maxTokens,
        extra: samplerFields(ai.sampler, ai.preset),
        stop: guardFor && ai.guardUserLines ? userStopSequences(guardFor) : undefined,
        signal: controller.signal,
        onText
      })
    } finally {
      this.active.delete(requestId)
    }
  }

  /**
   * Tidies a story reply: cuts lines the AI wrote for your character (if that guard
   * is on) and, when the reply ran out of room, an unfinished last sentence (if
   * that setting is on). If cutting would leave nothing, the reply is kept as it was.
   */
  private tidyReply(text: string, userName: string, ranOutOfRoom: boolean, final: boolean): string {
    const ai = this.settings.get().ai
    let out = text
    if (ai.guardUserLines) {
      const cut = cutUserLines(out, userName)
      if (cut.trim()) out = cut
    }
    if (final && ranOutOfRoom && ai.trimUnfinished) out = trimUnfinished(out)
    const bare = withoutChapterHeading(out)
    if (bare.trim()) out = bare
    return out
  }

  private rememberPicks(
    conversationId: string,
    universeId: string | null,
    prompt: PreparedPrompt['prompt'],
    method: MemoryPicksView['method']
  ): void {
    if (!prompt.memoryPicks || !universeId) return
    this.picks.set(conversationId, {
      universeId,
      picks: prompt.memoryPicks,
      dropped: prompt.memoriesDropped ?? 0,
      method,
      at: new Date().toISOString()
    })
  }

  /** Which memories the narrator was given for the newest reply in this chat, if any since the app started. */
  memoryPicks(conversationId: string): MemoryPicksView | null {
    const found = this.picks.get(conversationId)
    if (!found || found.universeId !== this.universes.openUniverseId) return null
    const { universeId: _, ...view } = found
    return view
  }

  /** True while a reply is being written in this chat. */
  isReplying(conversationId: string): boolean {
    for (const a of this.active.values()) if (a.conversationId === conversationId) return true
    return false
  }

  /** The Stop button. Whatever was written so far is kept. */
  stop(requestId: string): void {
    this.active.get(requestId)?.controller.abort()
  }

  /** Called before a universe is closed, switched or deleted. */
  stopAll(): void {
    for (const { controller } of this.active.values()) controller.abort()
    this.drafting?.abort()
  }

  private drafting: AbortController | null = null

  /**
   * "Fill in with AI": asks the AI to write the empty World & lore parts. `current`
   * is the form as it is now, saved or not. Returns only a draft; nothing is saved.
   * Returns null if it was cancelled.
   */
  async draftWorldLore(current: NarratorProfile): Promise<WorldLoreDraft | null> {
    if (this.drafting) throw new Error('The AI is already writing a draft.')
    const universeId = this.universes.openUniverseId
    const universe = await this.universes.describeOpen()
    const { ai } = this.settings.get()
    if (!ai.model && ai.preset === 'openai-compatible') throw new Error('Choose a model in Settings first.')
    const replyTokens = helperReplyTokens(ai, 1 / 2)
    const wanted = fieldsToDraft(current)
    const messages = buildDraftPrompt({
      universeName: universe.name,
      universeDescription: universe.description,
      current,
      memory: this.memory.worldMemory(),
      memoryBudget: Math.max(0, Math.floor((ai.contextTokens - replyTokens) * 0.4))
    })
    const controller = new AbortController()
    this.drafting = controller
    try {
      const result = await this.stream({
        baseUrl: ai.baseUrl,
        apiKey: this.settings.getApiKey(),
        model: ai.model,
        messages,
        temperature: 0.7,
        maxTokens: replyTokens,
        signal: controller.signal,
        onText: () => {}
      })
      if (result.stopped) return null
      if (this.universes.openUniverseId !== universeId) throw new Error('The universe was closed before the draft was finished.')
      return parseDraft(result.text, wanted)
    } finally {
      this.drafting = null
    }
  }

  /** Cancels "Fill in with AI". */
  stopDraft(): void {
    this.drafting?.abort()
  }

  get isGenerating(): boolean {
    return this.active.size > 0
  }

  /** True while a reply in this chat is being written (or waiting to start). */
  isGeneratingFor(conversationId: string): boolean {
    for (const a of this.active.values()) if (a.conversationId === conversationId) return true
    return false
  }
}
