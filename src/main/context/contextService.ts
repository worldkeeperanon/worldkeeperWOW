import { needsModel } from '@shared/aiServers'
import { helperReplyTokens } from '@shared/types'
import type { ContextEvent, ContextPhase, ContextStatus, ContextSummaryView } from '@shared/types'
import type { UniverseManager } from '../universes/universeManager'
import type { SettingsStore } from '../settings/settingsStore'
import type { ChatService } from '../chat/chatService'
import type { MemoryService } from '../memory/memoryService'
import { streamChatCompletion, type CompletionRequest, type CompletionResult } from '../ai/chatCompletion'
import { estimateTokens } from '../chat/promptBuilder'
import { buildSummaryPrompt, chunkMessages, cleanSummary, summaryWordTarget, type SummaryMessage } from './summaryPrompt'
import { SUMMARY_TEXT_MAX } from '@shared/validation'

type StreamFn = (req: CompletionRequest) => Promise<CompletionResult>

/** Low randomness: the summary should be faithful, not creative. */
const SUMMARY_TEMPERATURE = 0.3
/** An automatic refresh needs at least this many new messages beyond the ones kept, so it cannot repeat every turn. */
const MIN_NEW_MESSAGES = 4
/** At most this many Find memories rounds before a refresh (each reads as much as fits). */
const MAX_SCAN_ROUNDS = 4

interface Running {
  controller: AbortController
  automatic: boolean
  phase: ContextPhase
  /** Settles (never rejects) when the refresh ends, however it ends. */
  done: Promise<void>
}

/** Thrown when you press Cancel or Skip; not reported as an error. */
class Cancelled extends Error {}

/**
 * Automatic context rollover ("refresh").
 *
 * A model can only read so much at once. When a chat's prompt gets close to that
 * limit, this:
 *   1. checks that the messages it will cover are saved (they always are: a message
 *      is saved the moment it finishes, and a refresh never runs while a reply is
 *      being written),
 *   2. runs Find memories on unread messages, so new facts become suggestions in
 *      Memory review (it does NOT wait for you to approve them),
 *   3. asks the AI to update the "Story so far" summary with the older messages,
 *   4. saves that summary as a new version, linked to the messages it covers.
 *
 * From then on each reply's prompt is rebuilt from the instructions, memories, the
 * summary and the newest messages (see ChatService.preparePrompt). The chat on
 * screen and in the database is never changed.
 *
 * Isolation guard: like replies and scans, a refresh that is still running when the
 * universe is closed or switched is cancelled and saves nothing.
 */
export class ContextService {
  private readonly running = new Map<string, Running>()

  constructor(
    private readonly universes: UniverseManager,
    private readonly settings: SettingsStore,
    private readonly chat: ChatService,
    private readonly memory: MemoryService,
    private readonly emit: (event: ContextEvent) => void = () => {},
    private readonly stream: StreamFn = streamChatCompletion
  ) {
    // Replies wait for a refresh of their chat to finish.
    chat.beforeGenerate = (conversationId) => this.waitIfRunning(conversationId)
  }

  /** How full the context is for the branch on screen. */
  async status(conversationId: string): Promise<ContextStatus> {
    const { context } = this.settings.get()
    const view = this.chat.repo.getConversation(conversationId)
    const leaf = view.messages.at(-1)?.id ?? null
    const prepared = await this.chat.preparePrompt(conversationId, leaf)
    const run = this.running.get(conversationId)
    const newMessages = this.newMessagesBeyondKept(prepared.branchLength, prepared.cutIndex)
    return {
      conversationId,
      usedTokens: prepared.prompt.fullTokens,
      budgetTokens: prepared.budgetTokens,
      // Rounded down, so the number shown never says 75% when the refresh (at 75%) has not started.
      percent: Math.floor((prepared.prompt.fullTokens / prepared.budgetTokens) * 100),
      ...splitUse(prepared.prompt),
      thresholdPercent: context.thresholdPercent,
      summary: prepared.summary,
      messagesSent: prepared.branchLength - (prepared.cutIndex + 1),
      running: run !== undefined,
      phase: run?.phase ?? null,
      canRollover: newMessages > 0
    }
  }

  /** Every summary of a chat, newest first. */
  versions(conversationId: string): ContextSummaryView[] {
    this.chat.repo.getConversation(conversationId) // checks the chat exists in the open universe
    return this.chat.context.list(conversationId)
  }

  /**
   * Called after each AI reply is saved. Starts a refresh in the background if
   * automatic refreshes are on and the context is past the threshold. Returns true
   * if one started (it then also takes care of reading for memories).
   */
  async maybeRollover(conversationId: string): Promise<boolean> {
    const { context } = this.settings.get()
    if (!context.autoRollover || this.running.has(conversationId) || this.chat.isGeneratingFor(conversationId)) return false
    try {
      const leaf = this.chat.repo.getConversation(conversationId).messages.at(-1)?.id ?? null
      const prepared = await this.chat.preparePrompt(conversationId, leaf)
      const percent = (prepared.prompt.fullTokens / prepared.budgetTokens) * 100
      if (percent < context.thresholdPercent) return false
      if (this.newMessagesBeyondKept(prepared.branchLength, prepared.cutIndex) < MIN_NEW_MESSAGES) return false
    } catch {
      return false
    }
    this.rollover(conversationId, true).catch((error: Error) => {
      if (!(error instanceof Cancelled)) console.warn('[context] automatic refresh failed:', error.message)
    })
    return true
  }

  /**
   * Refreshes the context now (the Refresh context button, or automatically).
   * Resolves with the new summary.
   */
  rollover(conversationId: string, automatic = false): Promise<ContextSummaryView> {
    if (this.running.has(conversationId)) return Promise.reject(new Error('The context of this chat is already being refreshed.'))
    if (this.chat.isGeneratingFor(conversationId))
      return Promise.reject(new Error('A reply is being written. Refresh the context once it has finished.'))

    const controller = new AbortController()
    let finish!: () => void
    const entry: Running = { controller, automatic, phase: 'memories', done: new Promise<void>((r) => (finish = r)) }
    this.running.set(conversationId, entry)
    const work = this.runRollover(conversationId, entry)
    work
      .catch((error: Error) => {
        if (error instanceof Cancelled) this.emit({ conversationId, state: 'cancelled', automatic })
        else this.emit({ conversationId, state: 'failed', automatic, error: error.message })
      })
      .finally(() => {
        this.running.delete(conversationId)
        finish()
      })
    return work.catch((error: Error) => {
      throw error instanceof Cancelled ? new Error('The context refresh was cancelled. Nothing was changed.') : error
    })
  }

  /** Cancel / Skip. Whatever was not finished is not saved; the chat is untouched. */
  cancel(conversationId: string): void {
    const run = this.running.get(conversationId)
    if (!run) return
    run.controller.abort()
    // The memory scan may be the step that is running.
    this.memory.cancel(conversationId)
  }

  /** Called before a universe is closed, switched or deleted. */
  cancelAll(): void {
    for (const id of [...this.running.keys()]) this.cancel(id)
  }

  isRunning(conversationId: string): boolean {
    return this.running.has(conversationId)
  }

  /** Makes a reply wait for a refresh of its chat that is running now. */
  async waitIfRunning(conversationId: string): Promise<void> {
    const run = this.running.get(conversationId)
    if (!run) return
    this.emit({ conversationId, state: 'running', automatic: run.automatic, phase: run.phase, replyWaiting: true })
    await run.done
  }

  /**
   * Saves your own edited version of the summary in use. It is a new version; the
   * one it replaces is kept.
   */
  editSummary(conversationId: string, summaryId: string, text: string): ContextSummaryView {
    if (this.running.has(conversationId)) throw new Error('Wait for the context refresh to finish first.')
    const trimmed = text.trim()
    if (!trimmed) throw new Error('The summary cannot be empty.')
    if (trimmed.length > SUMMARY_TEXT_MAX) throw new Error(`The summary can be at most ${SUMMARY_TEXT_MAX} characters.`)
    const base = this.chat.context.get(summaryId)
    if (!base || base.conversationId !== conversationId) throw new Error('That summary was not found in this chat.')
    return this.chat.context.add({
      conversationId,
      cutMessageId: base.cutMessageId,
      previousId: base.id,
      kind: 'edit',
      summary: trimmed,
      sourceMessageIds: base.sourceMessageIds,
      coveredMessages: base.coveredMessages,
      model: null,
      rawResponse: null,
      pendingProposals: base.pendingProposals
    })
  }

  // ------------------------------------------------------------------ steps

  private async runRollover(conversationId: string, run: Running): Promise<ContextSummaryView> {
    const universeId = this.universes.openUniverseId
    const { ai, context } = this.settings.get()
    if (!ai.model && needsModel(ai.preset)) throw new Error('Choose a model in Settings first.')
    const automatic = run.automatic
    const checkStillValid = () => {
      if (run.controller.signal.aborted) throw new Cancelled()
      if (this.universes.openUniverseId !== universeId)
        throw new Error('The universe was closed before the refresh finished, so nothing was saved.')
    }
    let warning: string | undefined

    // Step 1: read unread messages for memories. Suggestions wait in Memory review;
    // the refresh carries on without waiting for you to approve them.
    if (context.extractBeforeRollover) {
      this.setPhase(conversationId, run, 'memories')
      await this.memory.whenIdle(conversationId) // an automatic scan may already be running
      for (let round = 0; round < MAX_SCAN_ROUNDS; round++) {
        checkStillValid()
        if (this.memory.status(conversationId).unscannedMessages <= 0) break
        try {
          const r = await this.memory.scan(conversationId, true, true)
          if (r.cancelled || r.remainingMessages === 0) break
        } catch (error) {
          checkStillValid()
          warning = `Finding memories failed, so the summary was written without it: ${(error as Error).message}`
          break
        }
      }
      checkStillValid()
    }

    // Step 2: decide which messages the summary covers. The newest ones are kept
    // and sent in full; everything before them is folded into the summary.
    const view = this.chat.repo.getConversation(conversationId)
    const path = view.messages
    const active = this.chat.context.activeFor(conversationId, path.map((m) => m.id))
    const previousCut = active?.cutIndex ?? -1
    const cutIndex = path.length - 1 - context.keepRecentMessages
    if (cutIndex <= previousCut)
      throw new Error(
        `Nothing to refresh yet: the newest ${context.keepRecentMessages} messages are always sent in full, ` +
          'and everything before them is already in the summary.'
      )
    const covered = path.slice(previousCut + 1, cutIndex + 1)
    // Every message being summed up must already be in the database (never a half-written reply).
    const saved = new Set(this.chat.repo.historyUpTo(conversationId, path[cutIndex].id).map((m) => m.id))
    if (!covered.every((m) => saved.has(m.id))) throw new Error('Some messages are not saved yet. Try again in a moment.')

    const aiName = view.mode === 'narrator' ? 'Narrator' : (view.character?.name ?? 'Narrator')
    const toSummarise: SummaryMessage[] = covered.map((m) => ({
      speaker:
        m.role === 'user'
          ? (m.speakerName ?? view.userName)
          : m.role === 'assistant'
            ? m.generation?.interlude
              ? `${aiName}: Meanwhile, elsewhere${m.generation.interlude.title ? ` (${m.generation.interlude.title})` : ''}; ${view.userName} was not there`
              : aiName
            : 'Note',
      content: m.content
    }))

    // Step 3: write the summary. A long stretch is done in pieces, each updating the last.
    this.setPhase(conversationId, run, 'summary')
    const universe = await this.universes.describeOpen()
    const replyTokens = helperReplyTokens(ai, 1 / 4)
    let summary = active?.summary.summary ?? null
    let raw = ''
    let truncated = false
    let pieces: SummaryMessage[][] = [toSummarise]
    const maxWords = summaryWordTarget(ai.contextTokens, replyTokens)
    for (let i = 0; i < pieces.length; i++) {
      checkStillValid()
      const empty = buildSummaryPrompt({ universeName: universe.name, userName: view.userName, previousSummary: summary, messages: [], maxWords, tooLong: true })
      const fixed = empty.reduce((n, m) => n + estimateTokens(m.content), 0)
      const budget = ai.contextTokens - replyTokens - fixed - 64
      if (budget < 200) throw new Error('The context size in Settings is too small to write a summary. Make it larger, or keep fewer recent messages.')
      // Re-split what is left whenever the previous summary changes size.
      const rest = pieces.slice(i).flat()
      pieces = [...pieces.slice(0, i), ...chunkMessages(rest, budget)]
      // A summary cut off at the reply limit loses its end, which is the newest part of
      // "Story so far". So it is written once more, asked to be shorter, before keeping it.
      let result: CompletionResult | null = null
      for (let attempt = 0; attempt < 2; attempt++) {
        checkStillValid()
        const prompt = buildSummaryPrompt({
          universeName: universe.name,
          userName: view.userName,
          previousSummary: summary,
          messages: pieces[i],
          maxWords: attempt === 0 ? maxWords : Math.round(maxWords * 0.6),
          tooLong: attempt > 0
        })
        result = await this.stream({
          baseUrl: ai.baseUrl,
          apiKey: this.settings.getApiKey(),
          model: ai.model,
          messages: prompt,
          temperature: SUMMARY_TEMPERATURE,
          maxTokens: replyTokens,
          signal: run.controller.signal,
          onText: (text) =>
            this.emit({ conversationId, state: 'running', automatic, phase: 'summary', progressChars: text.length })
        })
        if (result.stopped) throw new Cancelled()
        raw += (raw ? '\n\n----- next part -----\n\n' : '') + result.text
        if (result.finishReason !== 'length') break
      }
      checkStillValid()
      const cleaned = cleanSummary(result!.text)
      if (!cleaned) throw new Error('The AI sent back an empty summary, so nothing was changed. Try again, or try a different model.')
      if (result!.finishReason === 'length') truncated = true
      summary = cleaned.slice(0, SUMMARY_TEXT_MAX)
    }
    if (truncated) {
      warning = [warning, 'The summary hit the reply length limit and may be cut short. You can read and edit it in Story so far.']
        .filter(Boolean)
        .join(' ')
    }

    // Step 4: save it as a new version. The chat itself is not touched.
    checkStillValid()
    const saved_ = this.chat.context.add({
      conversationId,
      cutMessageId: path[cutIndex].id,
      previousId: active?.summary.id ?? null,
      kind: automatic ? 'automatic' : 'manual',
      summary: summary!,
      sourceMessageIds: covered.map((m) => m.id),
      coveredMessages: cutIndex + 1,
      model: ai.model || null,
      rawResponse: raw,
      pendingProposals: this.memory.repo.pendingCount()
    })
    this.emit({ conversationId, state: 'done', automatic, summary: saved_, warning })
    return saved_
  }

  private setPhase(conversationId: string, run: Running, phase: ContextPhase): void {
    run.phase = phase
    this.emit({ conversationId, state: 'running', automatic: run.automatic, phase })
  }

  /** Messages on the branch that are neither in the summary nor among the newest ones kept in full. */
  private newMessagesBeyondKept(branchLength: number, cutIndex: number): number {
    const keep = this.settings.get().context.keepRecentMessages
    return branchLength - keep - (cutIndex + 1)
  }
}

/**
 * Splits the context use into its parts for the meter: memories picked for the scene,
 * the story itself, and (the rest) the world, rules and characters sent every time.
 */
export function splitUse(prompt: { fullTokens: number; parts: Array<{ label: string; tokens: number }> }): {
  memoryTokens: number
  storyTokens: number
} {
  const sum = (labels: string[]) => prompt.parts.filter((p) => labels.includes(p.label)).reduce((n, p) => n + p.tokens, 0)
  const instructions = prompt.parts.reduce((n, p) => n + p.tokens, 0)
  const messages = Math.max(0, prompt.fullTokens - instructions)
  return { memoryTokens: sum(['Saved memories', 'Story threads']), storyTokens: messages + sum(['Story so far']) }
}
