import type { ChatMessage } from '../chat/promptBuilder'

export interface CompletionRequest {
  baseUrl: string
  apiKey: string | null
  /** Empty = let the server choose (fine for KoboldCpp, which serves one model). */
  model: string
  messages: ChatMessage[]
  temperature: number
  maxTokens: number
  /** Extra sampler fields for the request body (see shared/samplers.ts). */
  extra?: Record<string, unknown>
  /** Text that ends the reply as soon as the AI writes it. */
  stop?: string[]
  signal: AbortSignal
  /** Called with the whole reply so far, every time more text arrives. */
  onText: (textSoFar: string) => void
}

export interface CompletionResult {
  text: string
  finishReason: string | null
  /** True if the request was cancelled with the Stop button. */
  stopped: boolean
}

/**
 * Sends a chat to an OpenAI-compatible server (OpenAI, KoboldCpp, LM Studio, ...)
 * and streams the reply back.
 *
 * With `stream: true` the server does not wait until the whole reply is written.
 * It sends "Server-Sent Events": lines like
 *     data: {"choices":[{"delta":{"content":"Hel"}}]}
 *     data: {"choices":[{"delta":{"content":"lo"}}]}
 *     data: [DONE]
 * and we glue the pieces together as they arrive.
 */
export async function streamChatCompletion(req: CompletionRequest): Promise<CompletionResult> {
  let url: URL
  try {
    url = new URL(req.baseUrl.replace(/\/+$/, '') + '/chat/completions')
  } catch {
    throw new Error('The base URL in Settings is not a valid web address.')
  }

  const body: Record<string, unknown> = {
    ...req.extra,
    messages: req.messages,
    temperature: req.temperature,
    max_tokens: req.maxTokens,
    stream: true
  }
  if (req.model) body.model = req.model
  if (req.stop?.length) body.stop = req.stop.slice(0, 4)

  let text = ''
  let finishReason: string | null = null
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(req.apiKey ? { Authorization: `Bearer ${req.apiKey}` } : {})
      },
      body: JSON.stringify(body),
      signal: req.signal
    })
  } catch (error) {
    if (req.signal.aborted) return { text, finishReason, stopped: true }
    throw new Error(
      `Could not reach the AI server at ${url.origin}. Is it running? (${(error as Error).message})`
    )
  }

  if (!response.ok) throw new Error(await describeHttpError(response))

  // Some servers ignore stream: true and answer with one ordinary JSON reply.
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('text/event-stream')) {
    const json = (await response.json()) as CompletionChunk
    text = json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text ?? ''
    req.onText(text)
    return { text, finishReason: json.choices?.[0]?.finish_reason ?? null, stopped: false }
  }

  const parser = new SseParser()
  const decoder = new TextDecoder()
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      for (const data of parser.push(decoder.decode(chunk, { stream: true }))) {
        if (data === '[DONE]') return { text, finishReason, stopped: false }
        let parsed: CompletionChunk
        try {
          parsed = JSON.parse(data) as CompletionChunk
        } catch {
          continue // ignore keep-alive or malformed lines
        }
        if (parsed.error) throw new Error(`The AI server reported an error: ${errorText(parsed.error)}`)
        const choice = parsed.choices?.[0]
        const piece = choice?.delta?.content ?? choice?.text ?? ''
        if (piece) {
          text += piece
          req.onText(text)
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason
      }
    }
  } catch (error) {
    if (req.signal.aborted) return { text, finishReason, stopped: true }
    throw error
  }
  return { text, finishReason, stopped: false }
}

/**
 * Splits a stream of text into Server-Sent Event "data" payloads.
 * Network chunks can end in the middle of a line, so unfinished text is kept
 * until the rest arrives.
 */
export class SseParser {
  private buffer = ''
  private dataLines: string[] = []

  push(chunk: string): string[] {
    this.buffer += chunk
    const events: string[] = []
    let newline: number
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '')
      this.buffer = this.buffer.slice(newline + 1)
      if (line === '') {
        // A blank line ends one event.
        if (this.dataLines.length) events.push(this.dataLines.join('\n'))
        this.dataLines = []
      } else if (line.startsWith('data:')) {
        this.dataLines.push(line.slice(5).replace(/^ /, ''))
      }
      // Other fields (event:, id:, comments starting with ":") are ignored.
    }
    return events
  }
}

interface CompletionChunk {
  choices?: Array<{
    delta?: { content?: string | null }
    message?: { content?: string }
    text?: string
    finish_reason?: string | null
  }>
  error?: unknown
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error) return String(error.message)
  return JSON.stringify(error)
}

async function describeHttpError(response: Response): Promise<string> {
  let detail = ''
  try {
    const json = (await response.json()) as { error?: unknown; detail?: unknown }
    detail = errorText(json.error ?? json.detail ?? '')
  } catch {
    // body was not JSON
  }
  if (response.status === 401 || response.status === 403)
    return `The AI server refused the API key (HTTP ${response.status}). Check it in Settings.`
  if (response.status === 404)
    return 'The AI server has no /chat/completions address. Check the base URL in Settings (it usually ends in /v1).'
  return `The AI server answered with HTTP ${response.status}${detail ? `: ${detail}` : '.'}`
}
