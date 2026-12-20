import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniverseManager } from '../src/main/universes/universeManager'
import { SettingsStore } from '../src/main/settings/settingsStore'
import { ChatService } from '../src/main/chat/chatService'
import { MemoryService } from '../src/main/memory/memoryService'
import { ContextService } from '../src/main/context/contextService'
import { chunkMessages, cleanSummary, summaryWordTarget } from '../src/main/context/summaryPrompt'
import type { CompletionRequest, CompletionResult } from '../src/main/ai/chatCompletion'
import type { ContextEvent } from '../src/shared/types'

let root: string
let universes: UniverseManager
let settings: SettingsStore
let chat: ChatService
let memory: MemoryService
let context: ContextService
let requests: CompletionRequest[]
let events: ContextEvent[]
/** When set, summary requests wait for this before answering (to test waiting). */
let summaryGate: Promise<void> | null
/** How many summary answers are cut off at the reply limit before one fits. */
let summaryCuts: number

const SUMMARY = '## Current scene\nThe ferry deck at dusk. Mira holds the rope.\n## Story so far\n- Sage boarded the ferry.'

const isSummary = (req: CompletionRequest) => req.messages[0].content.includes('continuity notes')
const isScan = (req: CompletionRequest) => req.messages[0].content.includes('memory keeper')

async function fakeAi(req: CompletionRequest): Promise<CompletionResult> {
  requests.push(req)
  if (isSummary(req)) {
    // Like the real server connection, a request stops as soon as it is aborted.
    if (summaryGate)
      await Promise.race([summaryGate, new Promise<void>((r) => req.signal?.addEventListener('abort', () => r()))])
    if (req.signal?.aborted) return { text: '', finishReason: null, stopped: true }
    if (summaryCuts > 0) {
      summaryCuts--
      return { text: `${SUMMARY.slice(0, 40)}`, finishReason: 'length', stopped: false }
    }
    const text = `Sure! Here are the notes.\n${SUMMARY}`
    req.onText(text)
    return { text, finishReason: 'stop', stopped: false }
  }
  if (isScan(req)) {
    const text = JSON.stringify({
      facts: [{ type: 'location', name: 'Harrowgate', kind: 'town', inside: '', summary: '', message: 1, quote: 'Harrowgate' }]
    })
    return { text, finishReason: 'stop', stopped: false }
  }
  const text = `(Narrator)\nThe river carries the ferry onward toward Harrowgate. ${'The water is dark and slow. '.repeat(8)}`
  req.onText(text)
  return { text, finishReason: 'stop', stopped: false }
}

const db = () => universes.requireOpenDatabase()
const count = (sql: string, ...p: string[]) => Number((db().prepare(sql).get(...p) as { n: number }).n)
const waitFor = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(check()).toBe(true)
}

/** A narrator chat with `turns` exchanges (each a user message and an AI reply). */
function makeChat(turns: number) {
  const view = chat.repo.createConversation({ title: 'Ferry', userName: 'Sage', userPersona: '', openingScene: '' })
  let parent: string | null = null
  const ids: string[] = []
  for (let i = 0; i < turns; i++) {
    parent = chat.repo.addMessage(view.id, parent, 'user', `Turn ${i}: I ask about Harrowgate. ${'Tell me more. '.repeat(35)}`, null)
    ids.push(parent)
    parent = chat.repo.addMessage(view.id, parent, 'assistant', `(Narrator)\nReply ${i}. ${'The fog rolls in. '.repeat(30)}`, null)
    ids.push(parent)
  }
  return { id: view.id, ids }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'worldkeeper-context-'))
  universes = new UniverseManager(join(root, 'Universes'))
  settings = new SettingsStore(join(root, 'settings.json'), { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s })
  await settings.update({
    ai: { contextTokens: 2048, maxTokens: 100 },
    context: { keepRecentMessages: 4, safetyMarginTokens: 0, thresholdPercent: 75 }
  })
  requests = []
  events = []
  summaryGate = null
  summaryCuts = 0
  chat = new ChatService(universes, settings, fakeAi)
  memory = new MemoryService(universes, settings, () => {}, fakeAi)
  context = new ContextService(universes, settings, chat, memory, (e) => events.push(e), fakeAi)
  const u = await universes.create({ name: 'Rivers', description: '' })
  await universes.open(u.id)
})

afterEach(() => {
  universes.close()
  rmSync(root, { recursive: true, force: true })
})

describe('context rollover', () => {
  it('measures how full the context is', async () => {
    const small = makeChat(1)
    const s = await context.status(small.id)
    expect(s.budgetTokens).toBe(1948)
    expect(s.percent).toBeLessThan(75)
    expect(s.summary).toBeNull()
    expect(s.canRollover).toBe(false)
  })

  it('refreshes automatically past the threshold, without touching the chat', async () => {
    const c = makeChat(6) // 12 messages, well past 75% of 1948 tokens
    const before = chat.repo.getConversation(c.id).messages.map((m) => [m.id, m.content])
    expect((await context.status(c.id)).percent).toBeGreaterThan(75)

    expect(await context.maybeRollover(c.id)).toBe(true)
    await waitFor(() => events.some((e) => e.state === 'done'))

    // Memories were looked for first, then the summary was written.
    const kinds = requests.map((r) => (isScan(r) ? 'scan' : isSummary(r) ? 'summary' : 'reply'))
    expect(kinds.indexOf('scan')).toBeLessThan(kinds.indexOf('summary'))
    expect(count("SELECT COUNT(*) AS n FROM memory_proposals WHERE status = 'pending'")).toBeGreaterThan(0)

    // The visible chat and the database are unchanged.
    expect(chat.repo.getConversation(c.id).messages.map((m) => [m.id, m.content])).toEqual(before)
    expect(count('SELECT COUNT(*) AS n FROM messages')).toBe(12)
    expect(count('SELECT COUNT(*) AS n FROM conversations')).toBe(1)

    const s = await context.status(c.id)
    expect(s.summary?.summary).toBe(SUMMARY) // chatter before the first heading is dropped
    expect(s.summary?.kind).toBe('automatic')
    expect(s.summary?.cutMessageId).toBe(c.ids[7]) // 12 messages, newest 4 kept
    expect(s.summary?.sourceMessageIds).toEqual(c.ids.slice(0, 8))
    expect(s.summary?.pendingProposals).toBeGreaterThan(0)
    expect(s.messagesSent).toBe(4)
    expect(s.percent).toBeLessThan(75)

    // The next reply gets the summary and only the newest messages.
    requests = []
    await chat.generate({ requestId: 'r1', conversationId: c.id, parentId: c.ids[11] }, () => {})
    const prompt = requests.find((r) => !isSummary(r) && !isScan(r))!.messages
    expect(prompt[0].content).toContain('Story so far')
    expect(prompt[0].content).toContain('Mira holds the rope')
    expect(prompt.slice(1).map((m) => m.content.slice(0, 7))).toEqual(['Turn 4:', '(Narrat', 'Turn 5:', '(Narrat'])
  })

  it('keeps the notes in proportion, and writes them again shorter when they get cut off', async () => {
    const c = makeChat(6)
    summaryCuts = 1
    const saved = await context.rollover(c.id)
    const asks = requests.filter(isSummary)
    expect(asks[0].messages[0].content).toMatch(/Keep the whole notes under about \d+ words/)
    expect(asks[1].messages[1].content).toContain('Your last notes were too long and got cut off')
    expect(asks.filter((r) => r.messages[1].content.includes('too long'))).toHaveLength(1)
    // The cut-off answer is not the one kept.
    expect(saved.summary).toBe(SUMMARY)
    expect(events.find((e) => e.state === 'done')?.warning).toBeUndefined()
  })

  it('warns when the notes are still cut off after writing them again', async () => {
    const c = makeChat(6)
    summaryCuts = 2
    await context.rollover(c.id)
    // Written once more, not again and again.
    expect(requests.filter((r) => isSummary(r) && r.messages[1].content.includes('too long'))).toHaveLength(1)
    expect(events.find((e) => e.state === 'done')?.warning).toContain('may be cut short')
  })

  it('does not refresh again until enough new messages have arrived', async () => {
    const c = makeChat(6)
    await context.rollover(c.id)
    expect(await context.maybeRollover(c.id)).toBe(false)
    await expect(context.rollover(c.id)).rejects.toThrow('Nothing to refresh yet')
  })

  it('a new summary continues the previous one', async () => {
    const c = makeChat(6)
    const first = await context.rollover(c.id)
    let parent = c.ids[11]
    for (let i = 0; i < 2; i++) {
      parent = chat.repo.addMessage(c.id, parent, 'user', 'More.', null)
      parent = chat.repo.addMessage(c.id, parent, 'assistant', '(Narrator)\nYes.', null)
    }
    requests = []
    const second = await context.rollover(c.id)
    expect(second.previousId).toBe(first.id)
    expect(second.kind).toBe('manual')
    const req = requests.find(isSummary)!
    expect(req.messages[1].content).toContain('PREVIOUS NOTES (update these)')
    expect(req.messages[1].content).toContain('Mira holds the rope')
    expect(req.messages[1].content).not.toContain('Turn 0:') // already in the first summary
    expect(context.versions(c.id)).toHaveLength(2)
  })

  it('a branch made before the summary does not use it', async () => {
    const c = makeChat(6)
    await context.rollover(c.id)
    // Reroll the reply to the 2nd message: the new branch does not contain the cut message.
    chat.repo.addMessage(c.id, c.ids[2], 'assistant', '(Narrator)\nA different reply.', null)
    const s = await context.status(c.id)
    expect(s.summary).toBeNull()
    // Back on the original branch, the summary applies again.
    chat.repo.selectBranch(c.id, c.ids[3])
    expect((await context.status(c.id)).summary).not.toBeNull()
  })

  it('a reply waits for a running refresh, then uses the new summary', async () => {
    const c = makeChat(6)
    let open!: () => void
    summaryGate = new Promise((r) => (open = r))
    const refreshing = context.rollover(c.id)
    await waitFor(() => requests.some(isSummary))

    const replying = chat.generate({ requestId: 'r1', conversationId: c.id, parentId: c.ids[11] }, () => {})
    await waitFor(() => events.some((e) => e.replyWaiting))
    // The refresh cannot start a second time, and no reply was sent yet.
    await expect(context.rollover(c.id)).rejects.toThrow('already being refreshed')
    expect(requests.filter((r) => !isSummary(r) && !isScan(r))).toHaveLength(0)

    open()
    await refreshing
    await replying
    const reply = requests.find((r) => !isSummary(r) && !isScan(r))!
    expect(reply.messages[0].content).toContain('Mira holds the rope')
    expect(count('SELECT COUNT(*) AS n FROM messages')).toBe(13) // exactly one reply added
  })

  it('Skip lets a waiting reply go ahead with the old context, and saves nothing', async () => {
    const c = makeChat(6)
    summaryGate = new Promise(() => {}) // never answers by itself
    const refreshing = context.rollover(c.id).catch((e: Error) => e)
    await waitFor(() => requests.some(isSummary))
    const replying = chat.generate({ requestId: 'r1', conversationId: c.id, parentId: c.ids[11] }, () => {})
    await waitFor(() => events.some((e) => e.replyWaiting))
    context.cancel(c.id)
    expect(String(await refreshing)).toContain('cancelled')
    summaryGate = null
    await replying
    expect(count('SELECT COUNT(*) AS n FROM messages')).toBe(13) // the reply went ahead
    expect(count('SELECT COUNT(*) AS n FROM context_summaries')).toBe(0)
    expect(events.some((e) => e.state === 'cancelled')).toBe(true)
  }, 10000)

  it('never starts while a reply is being written', async () => {
    const c = makeChat(6)
    let release!: () => void
    const slow = new ChatService(universes, settings, async () => {
      await new Promise<void>((r) => (release = r))
      return { text: '(Narrator)\nDone.', finishReason: 'stop', stopped: false }
    })
    const ctx = new ContextService(universes, settings, slow, memory, () => {}, fakeAi)
    const replying = slow.generate({ requestId: 'r', conversationId: c.id, parentId: c.ids[11] }, () => {})
    await waitFor(() => slow.isGeneratingFor(c.id) && release !== undefined)
    await expect(ctx.rollover(c.id)).rejects.toThrow('A reply is being written')
    expect(await ctx.maybeRollover(c.id)).toBe(false)
    release()
    await replying
  })

  it('keeps every version: edits are new rows and rows cannot be changed', async () => {
    const c = makeChat(6)
    const first = await context.rollover(c.id)
    const edited = context.editSummary(c.id, first.id, '## Current scene\nOn the dock instead.')
    expect(edited.kind).toBe('edit')
    expect(edited.previousId).toBe(first.id)
    expect(edited.cutMessageId).toBe(first.cutMessageId)
    expect((await context.status(c.id)).summary?.id).toBe(edited.id)
    expect(context.versions(c.id).map((v) => v.id)).toEqual([edited.id, first.id])
    expect(() => db().prepare("UPDATE context_summaries SET summary = 'x'").run()).toThrow('never changed')
    expect(() => db().prepare('DELETE FROM context_summaries').run()).toThrow()
  })

  it('a deleted message keeps its summary, which simply stops applying', async () => {
    const c = makeChat(6)
    await context.rollover(c.id)
    chat.repo.deleteMessage(c.id, c.ids[6])
    expect((await context.status(c.id)).summary).toBeNull()
    expect(count('SELECT COUNT(*) AS n FROM context_summaries')).toBe(1)
  })

  it('deleting a chat forever removes its summaries too', async () => {
    const c = makeChat(6)
    await context.rollover(c.id)
    chat.repo.deleteConversation(c.id)
    chat.repo.purgeConversation(c.id)
    expect(count('SELECT COUNT(*) AS n FROM context_summaries')).toBe(0)
  })

  it('saves nothing if the universe is closed during a refresh', async () => {
    const c = makeChat(6)
    let open!: () => void
    summaryGate = new Promise((r) => (open = r))
    const refreshing = context.rollover(c.id).catch((e: Error) => e)
    await waitFor(() => requests.some(isSummary))
    const id = universes.openUniverseId!
    universes.close()
    open()
    expect(String(await refreshing)).toMatch(/closed|cancelled/)
    await universes.open(id)
    expect(count('SELECT COUNT(*) AS n FROM context_summaries')).toBe(0)
  })

  it('works when finding memories is switched off', async () => {
    await settings.update({ context: { extractBeforeRollover: false } })
    const c = makeChat(6)
    await context.rollover(c.id)
    expect(requests.some(isScan)).toBe(false)
  })

  it('a failed memory scan does not stop the refresh', async () => {
    const failing = new MemoryService(universes, settings, () => {}, async () => {
      throw new Error('server down')
    })
    const ctx = new ContextService(universes, settings, chat, failing, (e) => events.push(e), fakeAi)
    const c = makeChat(6)
    await ctx.rollover(c.id)
    expect(events.find((e) => e.state === 'done')?.warning).toContain('server down')
  })
})

describe('summary helpers', () => {
  it('sizes the notes to the context and the reply limit', () => {
    expect(summaryWordTarget(32768, 4096)).toBe(1840) // 0.6 x 4096 tokens
    expect(summaryWordTarget(32768, 8192)).toBe(2050) // a twelfth of 32k
    expect(summaryWordTarget(2048, 512)).toBe(150)
  })

  it('splits long stretches into pieces that fit', () => {
    const msgs = Array.from({ length: 10 }, (_, i) => ({ speaker: 'Narrator', content: `${i} ${'x'.repeat(350)}` }))
    const pieces = chunkMessages(msgs, 300)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.flat()).toEqual(msgs)
  })

  it('cleans thinking and chatter from the answer', () => {
    expect(cleanSummary('<think>hmm</think>Okay!\n## Current scene\nDock.')).toBe('## Current scene\nDock.')
    expect(cleanSummary('   ')).toBe('')
  })
})
