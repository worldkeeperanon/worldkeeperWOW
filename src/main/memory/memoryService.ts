import { needsModel } from '@shared/aiServers'
import { helperReplyTokens } from '@shared/types'
import type { MemoryScanEvent, MemoryScanResult, MemoryScanStatus } from '@shared/types'
import type { UniverseManager } from '../universes/universeManager'
import type { SettingsStore } from '../settings/settingsStore'
import { streamChatCompletion, type CompletionRequest, type CompletionResult } from '../ai/chatCompletion'
import { ChatRepository } from '../chat/chatRepository'
import { estimateTokens } from '../chat/promptBuilder'
import { MemoryRepository } from './memoryRepository'
import { buildExtractionPrompt, fitMessages, type KnownEntity, type ScanMessage } from './extractionPrompt'
import { extractJson, parseFacts } from './parseFacts'
import { RumourRepository } from '../world/rumourRepository'
import { asBoardItems, buildRumourPrompt } from '../world/rumourPrompt'
import { BondRepository } from '../bonds/bondRepository'
import { ClockRepository } from '../world/clockRepository'
import { formatClock } from '@shared/calendar'

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n)
}

type StreamFn = (req: CompletionRequest) => Promise<CompletionResult>

/** How many already-scanned messages are shown to the AI before the new ones, for context. */
const CONTEXT_MESSAGES = 4
/** Low randomness: we want the AI to be careful, not creative. */
const SCAN_TEMPERATURE = 0.2

/**
 * Runs memory scans: picks the new messages, asks the AI for facts, checks its
 * answer and saves the good facts as PENDING suggestions. It never saves anything
 * to the world itself; that only happens when you approve a suggestion.
 *
 * A scan can be started with the Find memories button, or automatically after
 * every few replies if that is switched on in Settings.
 */
export class MemoryService {
  readonly repo: MemoryRepository
  private readonly chats: ChatRepository
  /** Running scans, by chat id. Only one scan per chat at a time. */
  private readonly running = new Map<string, AbortController>()
  /** The running scan of each chat, so others can wait for it to finish. */
  private readonly pending = new Map<string, Promise<unknown>>()

  constructor(
    private readonly universes: UniverseManager,
    private readonly settings: SettingsStore,
    private readonly emit: (event: MemoryScanEvent) => void = () => {},
    private readonly stream: StreamFn = streamChatCompletion
  ) {
    const getDb = () => universes.requireOpenDatabase()
    this.repo = new MemoryRepository(getDb)
    this.chats = new ChatRepository(getDb)
  }

  status(conversationId: string): MemoryScanStatus {
    const visible = this.chats.visibleMessages(conversationId)
    const done = this.repo.lastScannedIndex(conversationId, visible.map((m) => m.id))
    return {
      conversationId,
      unscannedMessages: visible.length - 1 - done,
      running: this.running.has(conversationId),
      lastScanAt: this.repo.lastScanAt(conversationId)
    }
  }

  /**
   * Reads the chat's new messages and turns what the AI finds into suggestions.
   * If the new messages do not all fit, the oldest are read first and
   * `remainingMessages` says how many are left for the next scan.
   */
  scan(conversationId: string, automatic = false, duringRefresh = false): Promise<MemoryScanResult> {
    if (this.running.has(conversationId)) return Promise.reject(new Error('This chat is already being scanned.'))
    const promise = this.runScan(conversationId, automatic, duringRefresh)
    const settled = promise.catch(() => undefined)
    this.pending.set(conversationId, settled)
    void settled.then(() => {
      if (this.pending.get(conversationId) === settled) this.pending.delete(conversationId)
    })
    return promise
  }

  /** Resolves when any scan of this chat that is running now has finished (or failed). */
  async whenIdle(conversationId: string): Promise<void> {
    await this.pending.get(conversationId)
  }

  isScanning(conversationId: string): boolean {
    return this.running.has(conversationId)
  }

  private async runScan(conversationId: string, automatic: boolean, duringRefresh: boolean): Promise<MemoryScanResult> {
    const emit = (event: MemoryScanEvent) => this.emit(duringRefresh ? { ...event, duringRefresh } : event)
    const universeId = this.universes.openUniverseId
    const conversation = this.chats.getConversation(conversationId)
    const ai = this.settings.get().ai
    if (!ai.model && needsModel(ai.preset)) throw new Error('Choose a model in Settings first.')

    const visible: ScanMessage[] = conversation.messages.map((m) => ({
      id: m.id,
      role: m.role,
      // A "Meanwhile..." scene is marked, so facts from it are not taken as things you saw.
      content: m.generation?.interlude
        ? `[Meanwhile, elsewhere${m.generation.interlude.title ? ` (${m.generation.interlude.title})` : ''}: ${conversation.userName} was not there.]\n${m.content}`
        : m.content,
      speaker: m.speakerName
    }))
    const done = this.repo.lastScannedIndex(conversationId, visible.map((m) => m.id))
    const fresh = visible.slice(done + 1)
    if (fresh.length === 0) {
      return { scanId: '', scannedMessages: 0, remainingMessages: 0, proposalsCreated: 0, dropped: 0, cancelled: false }
    }
    const context = visible.slice(Math.max(0, done + 1 - CONTEXT_MESSAGES), done + 1)

    // Room for the AI's answer: facts in JSON take space, so allow more than a chat reply.
    const replyTokens = helperReplyTokens(ai, 1 / 3)
    const known = this.fitKnown(this.repo.knownEntities(), Math.floor(ai.contextTokens * 0.15))
    const characterName = conversation.mode === 'character' ? (conversation.character?.name ?? null) : null
    const playerNames = [...new Set([...this.chats.playerNames(conversationId), ...this.repo.personaNames()])]
    const openThreads = this.repo.openThreadTitles()
    const bonds = new BondRepository(() => this.universes.requireOpenDatabase())
      .forPrompt(conversationId)
      .map((b) => `${b.name}: trust ${signed(b.trust)}, affection ${signed(b.affection)}, respect ${signed(b.respect)}${b.feeling ? ` ("${b.feeling}")` : ''}`)
    const clocks = new ClockRepository(() => this.universes.requireOpenDatabase())
    const calendar = clocks.config()
    const clock = calendar.configured ? formatClock(calendar, clocks.now(conversationId)).toLowerCase() : null
    const base = buildExtractionPrompt({ characterName, userName: conversation.userName, context, messages: [], known, playerNames, openThreads, bonds, clock })
    const used = base.reduce((n, m) => n + estimateTokens(m.content), 0)
    const { taken, remaining } = fitMessages(fresh, ai.contextTokens - replyTokens - used - 64)

    const prompt = buildExtractionPrompt({ characterName, userName: conversation.userName, context, messages: taken, known, playerNames, openThreads, bonds, clock })
    const model = ai.model || null
    const scanId = this.repo.startScan(conversationId, automatic, model)
    const controller = new AbortController()
    this.running.set(conversationId, controller)
    emit({ conversationId, state: 'running', automatic, progressChars: 0 })

    let result: CompletionResult
    try {
      result = await this.stream({
        baseUrl: ai.baseUrl,
        apiKey: this.settings.getApiKey(),
        model: ai.model,
        messages: prompt,
        temperature: SCAN_TEMPERATURE,
        maxTokens: replyTokens,
        signal: controller.signal,
        onText: (text) => emit({ conversationId, state: 'running', automatic, progressChars: text.length })
      })
    } catch (error) {
      this.running.delete(conversationId)
      this.safeFinish(universeId, scanId, { status: 'failed', error: (error as Error).message })
      emit({ conversationId, state: 'failed', automatic, error: (error as Error).message })
      throw error
    }
    this.running.delete(conversationId)

    // Closed or switched universe while the AI was reading: save nothing.
    if (this.universes.openUniverseId !== universeId) {
      throw new Error('The universe was closed before the scan finished, so nothing was saved.')
    }
    if (result.stopped) {
      this.repo.finishScan(scanId, { status: 'cancelled', rawResponse: result.text })
      const cancelled = { scanId, scannedMessages: 0, remainingMessages: fresh.length, proposalsCreated: 0, dropped: 0, cancelled: true }
      emit({ conversationId, state: 'done', automatic, result: cancelled })
      return cancelled
    }

    const parsed = withoutPlayers(parseFacts(result.text, taken), playerNames)
    if (parsed.error) {
      this.repo.finishScan(scanId, { status: 'failed', rawResponse: result.text, error: parsed.error })
      const preview = result.text.trim().replace(/\s+/g, ' ').slice(0, 300)
      const message =
        `${parsed.error} Nothing was saved. Try again, or try a different model.` +
        (preview ? ` The AI's answer began: "${preview}${result.text.trim().length > 300 ? '…' : ''}"` : '')
      emit({ conversationId, state: 'failed', automatic, error: message })
      throw new Error(message)
    }
    const created = this.repo.addProposals(scanId, conversationId, model, parsed.facts)
    this.repo.finishScan(scanId, {
      status: 'done',
      firstMessageId: taken[0].id,
      lastMessageId: taken[taken.length - 1].id,
      messageCount: taken.length,
      proposalCount: created,
      droppedCount: parsed.dropped,
      rawResponse: result.text
    })
    const scanResult: MemoryScanResult = {
      scanId,
      scannedMessages: taken.length,
      remainingMessages: remaining,
      proposalsCreated: created,
      dropped: parsed.dropped,
      cancelled: false
    }
    emit({ conversationId, state: 'done', automatic, result: scanResult })
    return scanResult
  }

  /**
   * "Listen for rumours": asks the AI what people in the world are saying about the
   * chat's recent events. What it writes becomes PENDING rumour suggestions, kept or
   * thrown away on the Rumours page (or in Memory review), like every AI memory.
   */
  async listenForRumours(conversationId: string, count = 4): Promise<{ created: number; dropped: number }> {
    if (this.running.has(conversationId)) throw new Error('This chat is busy with another AI job. Try again in a moment.')
    const universeId = this.universes.openUniverseId
    const universe = await this.universes.describeOpen()
    const conversation = this.chats.getConversation(conversationId)
    const ai = this.settings.get().ai
    if (!ai.model && needsModel(ai.preset)) throw new Error('Choose a model in Settings first.')
    const visible: ScanMessage[] = conversation.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ id: m.id, role: m.role, content: m.content, speaker: m.speakerName }))
    if (visible.length === 0) throw new Error('This chat has no story yet for people to talk about.')
    const narrator = this.chats.getNarrator()
    const world = [narrator.premise, universe.description].map((t) => t.trim()).filter(Boolean)[0]?.slice(0, 1500) ?? ''
    const getDb = () => this.universes.requireOpenDatabase()
    const clocks = new ClockRepository(getDb)
    const calendar = clocks.config()
    const clock = calendar.configured ? formatClock(calendar, clocks.now(conversationId)).toLowerCase() : null
    const existing = new RumourRepository(getDb)
      .forPrompt(conversationId, 20)
      .map((r) => r.headline)
      .concat(this.repo.listProposals().filter((p) => p.kind === 'rumour' && p.conversationId === conversationId).map((p) => p.fields.headline ?? ''))
      .filter(Boolean)
    const replyTokens = helperReplyTokens(ai, 1 / 4)
    const base = buildRumourPrompt({ universeName: universe.name, world, userName: conversation.userName, messages: [], existing, clock, count })
    const budget = ai.contextTokens - replyTokens - base.reduce((n, m) => n + estimateTokens(m.content), 0) - 64
    // The newest messages that fit, at most 24.
    const taken: ScanMessage[] = []
    let used = 0
    for (let i = visible.length - 1; i >= 0 && taken.length < 24; i--) {
      const cost = estimateTokens(visible[i].content) + 6
      if (taken.length > 0 && used + cost > budget) break
      used += cost
      taken.unshift(visible[i])
    }
    const prompt = buildRumourPrompt({ universeName: universe.name, world, userName: conversation.userName, messages: taken, existing, clock, count })
    const controller = new AbortController()
    this.running.set(conversationId, controller)
    let result: CompletionResult
    try {
      result = await this.stream({
        baseUrl: ai.baseUrl,
        apiKey: this.settings.getApiKey(),
        model: ai.model,
        messages: prompt,
        temperature: 0.9,
        maxTokens: replyTokens,
        signal: controller.signal,
        onText: () => {}
      })
    } finally {
      this.running.delete(conversationId)
    }
    if (this.universes.openUniverseId !== universeId) throw new Error('The universe was closed before the AI finished, so nothing was saved.')
    if (result.stopped) return { created: 0, dropped: 0 }
    const json = extractJson(result.text)
    if (json === null) {
      const preview = result.text.trim().replace(/\s+/g, ' ').slice(0, 200)
      throw new Error(`The AI did not answer with the expected list of rumours.${preview ? ` Its answer began: "${preview}…"` : ''}`)
    }
    const parsed = parseFacts(JSON.stringify(asBoardItems(json)), taken)
    if (parsed.error) throw new Error(parsed.error)
    const facts = parsed.facts.filter((f) => f.kind === 'rumour')
    if (!facts.length) return { created: 0, dropped: parsed.dropped }
    const model = ai.model || null
    const scanId = this.repo.startScan(conversationId, false, model)
    const created = this.repo.addProposals(scanId, conversationId, model, facts)
    this.repo.finishScan(scanId, { status: 'done', proposalCount: created, droppedCount: parsed.dropped, rawResponse: result.text })
    return { created, dropped: parsed.dropped }
  }

  /**
   * Called after each AI reply is saved. If automatic scans are on and enough new
   * messages have piled up, a scan starts in the background. Errors are reported
   * through the scan event instead of interrupting the chat.
   */
  maybeAutoScan(conversationId: string): void {
    const { autoScan, autoScanEvery } = this.settings.get().memory
    if (!autoScan || this.running.has(conversationId)) return
    try {
      if (this.status(conversationId).unscannedMessages < autoScanEvery) return
    } catch {
      return
    }
    this.scan(conversationId, true).catch((error: Error) => console.warn('[memory] automatic scan failed:', error.message))
  }

  cancel(conversationId: string): void {
    this.running.get(conversationId)?.abort()
  }

  /** Called before a universe is closed, switched or deleted. */
  cancelAll(): void {
    for (const c of this.running.values()) c.abort()
  }

  private safeFinish(universeId: string | null, scanId: string, outcome: Parameters<MemoryRepository['finishScan']>[1]) {
    if (this.universes.openUniverseId !== universeId) return
    try {
      this.repo.finishScan(scanId, outcome)
    } catch {
      // The log entry is not important enough to hide the real error.
    }
  }

  /** Keeps the KNOWN list within its share of the context (most recently changed first). */
  private fitKnown(known: KnownEntity[], budget: number): KnownEntity[] {
    const out: KnownEntity[] = []
    let used = 0
    for (const k of known) {
      const cost = estimateTokens(`- ${k.kind}: ${k.name} ${k.aliases.join(', ')}`)
      if (used + cost > budget) break
      used += cost
      out.push(k)
    }
    return out
  }
}

/**
 * Drops "character" facts about the player (a persona, or a name used in the chat),
 * in case the AI suggests them anyway: who you are is yours to write, on the
 * Personas page. Other facts about you (relationships, world state, knowledge,
 * events) are kept for you to review.
 */
export function withoutPlayers<T extends { facts: Array<{ kind: string; fields: Record<string, unknown> }>; dropped: number }>(
  parsed: T,
  playerNames: string[]
): T {
  const players = new Set(playerNames.map((n) => n.trim().toLowerCase()).filter(Boolean))
  const facts = parsed.facts.filter(
    (f) =>
      !(f.kind === 'character' && players.has(String(f.fields.name ?? '').trim().toLowerCase())) &&
      // Bonds are how OTHERS feel about you; your own feelings are yours to write.
      !(f.kind === 'bond' && players.has(String(f.fields.character ?? '').trim().toLowerCase()))
  )
  return { ...parsed, facts, dropped: parsed.dropped + parsed.facts.length - facts.length }
}
