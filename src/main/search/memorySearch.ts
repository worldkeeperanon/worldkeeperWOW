import type { DatabaseSync } from 'node:sqlite'
import type { MemoryRecordView, MemorySearchStatus, WorldMemoryView } from '@shared/types'
import type { SettingsStore } from '../settings/settingsStore'
import type { UniverseManager } from '../universes/universeManager'
import { lineFor } from '../chat/memoryPicker'
import { cosine, LocalEmbedder, ServerEmbedder, type Embedder } from './embedders'
import { keywordScores } from './keywordSearch'
import type { LocalModelManager } from './localModel'
import { textHash, VectorStore } from './vectorStore'

// Finds the memories that fit the scene, by meaning and by keywords.
//
// The result is a score from 0 to 1 for each memory ("how well does this fit what
// is happening right now?"). memoryPicker.ts uses those scores to pick a "Related
// to the scene" group, after the things named in the scene and their connections.
//
// Meaning search needs an embedder (the built-in model or your AI server). If
// there is none, or it fails, keyword search still works, so a reply is never held
// up or broken by this.

/** How many recent messages the scene is made of. Each is searched with separately. */
export const SCENE_QUERY_MESSAGES = 4
/** Most memories given a fingerprint while you wait for a reply; the rest are done in the background. */
const MAX_INLINE_NEW = 48

export interface SceneRelevance {
  /** Score from 0 to 1 by memory key ("<kind>:<id>"). Memories that don't fit are left out. */
  scores: Map<string, number>
  /** What was used: 'meaning' (and keywords) or 'keywords' only. */
  method: 'meaning' | 'keywords'
}

/** The key a memory's vector and score are stored under. */
export const memoryKey = (r: Pick<MemoryRecordView, 'kind' | 'id'>): string => `${r.kind}:${r.id}`

/** Every memory the narrator could be given. */
export function allRecords(memory: WorldMemoryView): MemoryRecordView[] {
  return [
    ...memory.worldState,
    ...memory.characters,
    ...memory.locations,
    ...memory.factions,
    ...(memory.lore ?? []),
    ...memory.relationships,
    ...memory.knowledge,
    ...memory.events,
    ...(memory.threads ?? []).filter((r) => r.thread?.status === 'resolved')
  ]
}

/** The text a memory is searched by: the same line the narrator reads. */
export const searchText = (r: MemoryRecordView): string => lineFor(r).replace(/^- /, '')

export class MemorySearch {
  private local: LocalEmbedder
  private lastProblem: string | null = null
  private indexing: Promise<void> | null = null
  private indexedCount = 0
  private totalCount = 0
  onChange: (status: MemorySearchStatus) => void = () => {}

  constructor(
    private readonly universes: UniverseManager,
    private readonly settings: SettingsStore,
    readonly models: LocalModelManager,
    private readonly loadMemory: () => WorldMemoryView
  ) {
    this.local = new LocalEmbedder(models.folder)
    models.onChange = () => this.onChange(this.status())
  }

  status(): MemorySearchStatus {
    const { memory } = this.settings.get()
    return {
      mode: memory.search,
      model: this.models.current,
      problem: this.lastProblem,
      indexed: this.indexedCount,
      total: this.totalCount,
      indexing: this.indexing !== null
    }
  }

  /** The embedder to use now, or null for keywords only. */
  private embedder(): Embedder | null {
    const { memory, ai } = this.settings.get()
    if (memory.search === 'server') return new ServerEmbedder(ai.baseUrl, this.settings.getApiKey(), memory.embeddingModel)
    if (memory.search === 'local' && this.models.isInstalled()) return this.local
    return null
  }

  /**
   * Scores every memory against the recent messages (newest last).
   * Never throws: if meaning search fails, the keyword scores are returned.
   */
  async relevance(memory: WorldMemoryView, recentMessages: string[]): Promise<SceneRelevance> {
    const records = allRecords(memory)
    const queries = recentMessages
      .slice(-SCENE_QUERY_MESSAGES)
      .map((m) => m.trim())
      .filter(Boolean)
      // Only the end of a very long message, which is what the next reply follows on from.
      .map((m) => (m.length > 1500 ? m.slice(-1500) : m))
    const docs = records.map((r) => ({ key: memoryKey(r), text: searchText(r) }))
    const keywords = keywordScores(docs, queries)
    const embedder = this.embedder()
    if (!embedder || queries.length === 0 || records.length === 0) return { scores: keywords, method: 'keywords' }

    try {
      const db = this.universes.requireOpenDatabase()
      const vectors = await this.ensureVectors(db, embedder, records, MAX_INLINE_NEW)
      const queryVectors = await embedder.embed(queries, 'query')
      const meaning = meaningScores(vectors, queryVectors, embedder.gap)
      this.setProblem(null)
      this.indexInBackground()
      return { scores: combine(meaning, keywords), method: 'meaning' }
    } catch (error) {
      this.setProblem(`Meaning search didn't work, so keywords were used instead. ${(error as Error).message}`)
      return { scores: keywords, method: 'keywords' }
    }
  }

  /**
   * Gives every memory of the open universe a fingerprint, in the background
   * (e.g. after a universe is opened or memories were approved). Safe to call
   * often: only one run happens at a time, and memories that already have an
   * up-to-date fingerprint are skipped.
   */
  indexInBackground(): void {
    if (this.indexing) return
    const embedder = this.embedder()
    const universeId = this.universes.openUniverseId
    if (!embedder || !universeId) return
    this.indexing = (async () => {
      try {
        const db = this.universes.requireOpenDatabase()
        const records = allRecords(this.loadMemory())
        // A little at a time, so a reply that starts meanwhile doesn't wait long.
        while (this.universes.openUniverseId === universeId) {
          const before = this.indexedCount
          await this.ensureVectors(db, embedder, records, 16)
          if (this.indexedCount >= this.totalCount || this.indexedCount === before) break
        }
      } catch (error) {
        this.setProblem(`Meaning search couldn't prepare your memories: ${(error as Error).message}`)
      } finally {
        this.indexing = null
        this.onChange(this.status())
      }
    })()
    this.onChange(this.status())
  }

  /** Makes sure up to `limit` missing fingerprints exist, and returns all usable ones. */
  private async ensureVectors(
    db: DatabaseSync,
    embedder: Embedder,
    records: MemoryRecordView[],
    limit: number
  ): Promise<Map<string, Float32Array>> {
    const universeId = this.universes.openUniverseId
    const store = new VectorStore(db)
    const saved = store.load(embedder.id)
    const result = new Map<string, Float32Array>()
    const missing: Array<{ key: string; hash: string; text: string }> = []
    for (const r of records) {
      const key = memoryKey(r)
      const text = searchText(r)
      const hash = textHash(text)
      const have = saved.get(key)
      if (have && have.hash === hash) result.set(key, have.vector)
      else missing.push({ key, hash, text })
    }
    const batch = missing.slice(0, limit)
    if (batch.length) {
      const made = await embedder.embed(
        batch.map((m) => m.text),
        'passage'
      )
      // The universe may have been closed while the model was working: never
      // write one world's fingerprints into another world's database.
      if (this.universes.openUniverseId !== universeId) throw new Error('The universe was closed.')
      // A server that switched to a model with a different vector size: start over.
      const size = made[0]?.length
      const mixed = [...result.values()].some((v) => v.length !== size)
      if (mixed) result.clear()
      store.save(
        embedder.id,
        batch.map((m, i) => ({ key: m.key, hash: m.hash, vector: made[i] }))
      )
      batch.forEach((m, i) => result.set(m.key, made[i]))
    }
    if (missing.length === 0 && records.length > 0) store.prune(embedder.id, new Set(records.map(memoryKey)))
    this.totalCount = records.length
    this.indexedCount = result.size
    return result
  }

  private setProblem(problem: string | null): void {
    if (problem === this.lastProblem) return
    this.lastProblem = problem
    if (problem) console.warn(problem)
    this.onChange(this.status())
  }
}

/**
 * Turns raw similarities into 0..1 scores. Each memory gets its best similarity to
 * any of the recent messages. What counts as "close" differs between models, so a
 * memory scores by how far it stands out from the world's other memories in this
 * scene, not by a fixed number (plus, for the built-in model, a measured minimum).
 */
export function meaningScores(
  vectors: Map<string, Float32Array>,
  queries: Float32Array[],
  gap?: { floor: number; full: number }
): Map<string, number> {
  const best = new Map<string, number>()
  for (const [key, v] of vectors) {
    let top = -1
    queries.forEach((q, i) => {
      // The newest message matters most; older ones count a little less.
      const weight = 1 - 0.03 * (queries.length - 1 - i)
      top = Math.max(top, cosine(v, q) * weight)
    })
    best.set(key, top)
  }
  const out = new Map<string, number>()
  const values = [...best.values()]
  if (values.length === 0) return out
  const mean = values.reduce((s, x) => s + x, 0) / values.length
  const spread = Math.sqrt(values.reduce((s, x) => s + (x - mean) ** 2, 0) / values.length)
  // With very few memories the spread says little; assume a typical one.
  const scale = Math.max(spread, 0.035)
  const clamp = (x: number) => Math.min(1, Math.max(0, x))
  for (const [key, sim] of best) {
    // Without a known model, a memory must stand out a bit more to count.
    let score = clamp(((sim - mean) / scale - (gap ? 0.75 : 1)) / 2)
    // For a model we know, it must also be clearly closer than average, so a
    // scene about nothing in particular ("Hello there") picks nothing.
    if (gap) score = Math.min(score, clamp((sim - mean - gap.floor) / (gap.full - gap.floor)))
    if (score > 0) out.set(key, score)
  }
  return out
}

/** Meaning and keywords together: either can find a memory, and both together count most. */
export function combine(meaning: Map<string, number>, keywords: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>()
  for (const key of new Set([...meaning.keys(), ...keywords.keys()])) {
    const m = meaning.get(key) ?? 0
    const k = keywords.get(key) ?? 0
    out.set(key, Math.min(1, Math.max(m, 0.85 * k) + 0.25 * Math.min(m, k)))
  }
  return out
}
