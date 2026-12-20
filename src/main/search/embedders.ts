import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

// An "embedder" turns text into a list of numbers (a vector, or "meaning
// fingerprint"). Texts that mean similar things get vectors that point in similar
// directions, even when they share no words: "the old blade" ends up close to
// "Kurogane, a cursed katana". Comparing two vectors is just a little arithmetic
// (cosine similarity, see below), so once every memory has its vector, finding the
// memories closest to the scene is fast.

export interface Embedder {
  /** Names the model, so vectors from different models are never compared. */
  readonly id: string
  /**
   * For a model we know: how much closer than average a memory must be to the
   * scene before it counts at all (floor), and to count fully (full). Without it,
   * memories are only compared with each other (see meaningScores).
   */
  readonly gap?: { floor: number; full: number }
  /**
   * `query` texts are the scene being searched with; `passage` texts are the
   * memories being searched. Some models treat the two a little differently.
   */
  embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]>
}

/** How alike two vectors are: 1 = same direction, 0 = unrelated. Both must be normalised. */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

/** Scales a vector to length 1, so cosine() is a plain dot product. */
export function normalise(v: Float32Array): Float32Array {
  let len = 0
  for (const x of v) len += x * x
  len = Math.sqrt(len) || 1
  for (let i = 0; i < v.length; i++) v[i] /= len
  return v
}

// ------------------------------------------------------------------ built-in model

/** The small model the app downloads once and runs on the CPU. */
export const LOCAL_MODEL = {
  id: 'bge-small-en-v1.5',
  label: 'bge-small (English)',
  /** Downloaded from the model's official page on Hugging Face. */
  files: [
    { name: 'tokenizer.json', url: 'https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/main/tokenizer.json' },
    { name: 'model.onnx', url: 'https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/main/onnx/model_quantized.onnx' }
  ],
  approxMegabytes: 34,
  /** bge models find passages best when a short question is introduced like this. */
  queryPrefix: 'Represent this sentence for searching relevant passages: ',
  /** Longest input in tokens; longer text is cut. */
  maxTokens: 512
} as const

/**
 * Runs the built-in model with ONNX Runtime's WebAssembly version. WebAssembly is
 * code that runs inside JavaScript itself, so nothing has to be compiled for
 * Windows and no extra program is installed. It needs no GPU and leaves your
 * graphics card to KoboldCpp.
 */
export class LocalEmbedder implements Embedder {
  readonly id = LOCAL_MODEL.id
  // Measured on test worlds: unrelated scenes ("Hello there") reach about 0.05
  // above average, clear matches 0.11 to 0.25.
  readonly gap = { floor: 0.055, full: 0.155 }
  private ready: Promise<LoadedModel> | null = null
  /** One job at a time: the model can't run two texts at once. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly modelFolder: string) {}

  embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]> {
    const job = this.queue.then(() => this.run(texts, kind))
    this.queue = job.catch(() => {})
    return job
  }

  private async run(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]> {
    const model = await this.load()
    const out: Float32Array[] = []
    // One at a time: inputs of different lengths would need padding, and with
    // texts this short it is fast enough (about 25 ms each).
    for (const text of texts) out.push(await model.embedOne(kind === 'query' ? LOCAL_MODEL.queryPrefix + text : text))
    return out
  }

  private load(): Promise<LoadedModel> {
    if (!this.ready) {
      this.ready = loadModel(this.modelFolder)
      this.ready.catch(() => (this.ready = null)) // try again next time
    }
    return this.ready
  }
}

interface LoadedModel {
  embedOne(text: string): Promise<Float32Array>
}

async function loadModel(folder: string): Promise<LoadedModel> {
  // Loaded only when meaning search is first used, so the app starts as fast as before.
  // (require, not import: plain CommonJS loads reliably from inside app.asar.)
  const ort = nodeRequire()('onnxruntime-web') as typeof import('onnxruntime-web')
  const { Tokenizer } = nodeRequire()('@huggingface/tokenizers') as typeof import('@huggingface/tokenizers')

  const runtime = runtimeFolder()
  ort.env.wasm.numThreads = 1
  ort.env.logLevel = 'error'
  ort.env.wasm.wasmPaths = { mjs: pathToFileURL(join(runtime, 'ort-wasm-simd-threaded.mjs')).href }
  ort.env.wasm.wasmBinary = await readFile(join(runtime, 'ort-wasm-simd-threaded.wasm'))

  const tokenizer = new Tokenizer(JSON.parse(await readFile(join(folder, 'tokenizer.json'), 'utf8')), {})
  const session = await ort.InferenceSession.create(await readFile(join(folder, 'model.onnx')))
  const wantsTypes = session.inputNames.includes('token_type_ids')

  return {
    async embedOne(text: string): Promise<Float32Array> {
      const encoded = tokenizer.encode(text)
      let ids = encoded.ids
      let mask = encoded.attention_mask
      if (ids.length > LOCAL_MODEL.maxTokens) {
        // Keep the [CLS] start and the [SEP] end marker, cut the middle off the end.
        ids = [...ids.slice(0, LOCAL_MODEL.maxTokens - 1), ids[ids.length - 1]]
        mask = mask.slice(0, LOCAL_MODEL.maxTokens)
      }
      const n = ids.length
      const feeds: Record<string, InstanceType<typeof ort.Tensor>> = {
        input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, n]),
        attention_mask: new ort.Tensor('int64', BigInt64Array.from(mask, BigInt), [1, n])
      }
      if (wantsTypes) feeds.token_type_ids = new ort.Tensor('int64', new BigInt64Array(n), [1, n])
      const output = await session.run(feeds)
      const hidden = output[session.outputNames[0]]
      const size = hidden.dims[2]
      // bge uses the first token's vector ([CLS]) as the meaning of the whole text.
      return normalise(Float32Array.from((hidden.data as Float32Array).subarray(0, size)))
    }
  }
}

/**
 * Where ONNX Runtime's WebAssembly files are. In the installed app they are
 * unpacked next to app.asar (see electron-builder.yml), because a WebAssembly
 * module cannot be imported from inside the packed archive.
 */
function runtimeFolder(): string {
  const dist = dirname(nodeRequire().resolve('onnxruntime-web'))
  const unpacked = dist.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  return existsSync(unpacked) ? unpacked : dist
}

/** `require` exists in the built app; tests run as ES modules without it. */
function nodeRequire(): NodeJS.Require {
  return typeof require === 'function' ? require : createRequire(join(process.cwd(), 'package.json'))
}

// ------------------------------------------------------------------ your AI server

/**
 * Uses the AI server's own /v1/embeddings, e.g. KoboldCpp started with an
 * embeddings model (--embeddingsmodel), LM Studio, or OpenAI.
 */
export class ServerEmbedder implements Embedder {
  readonly id: string

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string | null,
    private readonly model: string
  ) {
    this.id = `server:${baseUrl.replace(/\/+$/, '')}${model ? `:${model}` : ''}`
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return []
    const out: Float32Array[] = []
    // Small batches, so one huge request never times out.
    for (let i = 0; i < texts.length; i += 16) out.push(...(await this.batch(texts.slice(i, i + 16))))
    return out
  }

  private async batch(input: string[]): Promise<Float32Array[]> {
    const url = this.baseUrl.replace(/\/+$/, '') + '/embeddings'
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}) },
        body: JSON.stringify({ input, ...(this.model ? { model: this.model } : {}) }),
        signal: AbortSignal.timeout(60_000)
      })
    } catch (error) {
      throw new Error(`Could not reach the AI server for embeddings (${(error as Error).message}).`)
    }
    if (!response.ok) {
      const hint =
        response.status === 404 || response.status === 501 || response.status === 503
          ? ' Your AI server may not have an embeddings model loaded. In KoboldCpp, add one under "Embeds Model" (or start it with --embeddingsmodel).'
          : ''
      throw new Error(`The AI server refused the embeddings request (HTTP ${response.status}).${hint}`)
    }
    const json = (await response.json()) as { data?: Array<{ embedding?: number[]; index?: number }> }
    const data = json.data ?? []
    if (data.length !== input.length || data.some((d) => !Array.isArray(d.embedding) || d.embedding.length === 0))
      throw new Error('The AI server answered the embeddings request in a way Worldkeeper does not understand.')
    return [...data]
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((d) => normalise(Float32Array.from(d.embedding as number[])))
  }
}
