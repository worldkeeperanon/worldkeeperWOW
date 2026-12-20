import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { LocalModelState } from '@shared/types'
import { LOCAL_MODEL } from './embedders'

type FetchFn = typeof fetch

/**
 * Downloads the built-in meaning-search model once, into
 *   %APPDATA%\Worldkeeper\Models\bge-small-en-v1.5\
 * It is shared by all universes: it holds no world data, only the model itself.
 *
 * Each file is written to a ".part" file first and renamed when complete, so a
 * download that is cut off halfway never leaves a broken model behind.
 */
export class LocalModelManager {
  private state: LocalModelState = { status: 'missing', progress: 0, error: null }
  private running: Promise<void> | null = null
  /** Told about every change, so Settings can show progress. */
  onChange: (state: LocalModelState) => void = () => {}

  constructor(
    readonly folder: string,
    private readonly fetchFn: FetchFn = fetch
  ) {
    if (this.isInstalled()) this.state = { status: 'ready', progress: 1, error: null }
  }

  get current(): LocalModelState {
    return { ...this.state }
  }

  isInstalled(): boolean {
    return LOCAL_MODEL.files.every((f) => existsSync(join(this.folder, f.name)))
  }

  /** Starts the download (or joins the one already running). */
  download(): Promise<void> {
    if (this.isInstalled()) {
      this.set({ status: 'ready', progress: 1, error: null })
      return Promise.resolve()
    }
    if (!this.running) {
      this.running = this.run().finally(() => (this.running = null))
    }
    return this.running
  }

  private async run(): Promise<void> {
    this.set({ status: 'downloading', progress: 0, error: null })
    try {
      await mkdir(this.folder, { recursive: true })
      // Rough sizes, only to make the progress bar move evenly across both files.
      const weights = [0.02, 0.98]
      let done = 0
      for (const [i, file] of LOCAL_MODEL.files.entries()) {
        const target = join(this.folder, file.name)
        if (!existsSync(target)) {
          await this.fetchFile(file.url, target, (part) => this.set({ status: 'downloading', progress: done + weights[i] * part, error: null }))
        }
        done += weights[i]
      }
      this.set({ status: 'ready', progress: 1, error: null })
    } catch (error) {
      this.set({
        status: 'error',
        progress: 0,
        error: `The model couldn't be downloaded: ${(error as Error).message} Keyword search is used until it is.`
      })
      throw error
    }
  }

  private async fetchFile(url: string, target: string, onProgress: (fraction: number) => void): Promise<void> {
    const partial = `${target}.part`
    let response: Response
    try {
      response = await this.fetchFn(url, { redirect: 'follow' })
    } catch {
      throw new Error("couldn't reach Hugging Face, where the model is kept. Check your internet connection.")
    }
    if (!response.ok || !response.body) throw new Error(`the download server answered HTTP ${response.status}.`)
    const total = Number(response.headers.get('content-length') ?? 0)
    let received = 0
    const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
    body.on('data', (chunk: Buffer) => {
      received += chunk.length
      if (total > 0) onProgress(Math.min(1, received / total))
    })
    try {
      await pipeline(body, createWriteStream(partial))
      if (total > 0 && (await stat(partial)).size !== total) throw new Error('the download was cut off.')
      await rename(partial, target)
    } catch (error) {
      await rm(partial, { force: true })
      throw error
    }
  }

  private set(state: LocalModelState): void {
    this.state = state
    this.onChange(this.current)
  }
}
