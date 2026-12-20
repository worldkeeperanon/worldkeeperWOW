import type { ConnectionTestResult } from '@shared/types'

/**
 * Checks that an OpenAI-compatible server (OpenAI, KoboldCpp, LM Studio, etc.) answers.
 * Every such server offers GET {baseUrl}/models, which lists the available models.
 * This only tests the connection; sending chat messages comes in a later milestone.
 */
export async function testConnection(
  baseUrl: string,
  apiKey: string | null
): Promise<ConnectionTestResult> {
  let url: URL
  try {
    url = new URL(baseUrl.replace(/\/+$/, '') + '/models')
  } catch {
    return { ok: false, message: 'That base URL is not a valid web address.' }
  }
  try {
    const response = await fetch(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(8000)
    })
    if (response.status === 401 || response.status === 403)
      return { ok: false, message: `The server refused the API key (HTTP ${response.status}).` }
    if (!response.ok) return { ok: false, message: `The server answered with HTTP ${response.status}.` }
    const body = (await response.json()) as { data?: Array<{ id?: string }> }
    const models = (body.data ?? []).map((m) => m.id).filter((id): id is string => !!id)
    return {
      ok: true,
      message: models.length ? `Connected. ${models.length} model(s) available.` : 'Connected.',
      models
    }
  } catch (error) {
    const name = (error as Error).name
    if (name === 'TimeoutError') return { ok: false, message: 'No answer within 8 seconds.' }
    return {
      ok: false,
      message: `Could not reach the server. Is it running? (${(error as Error).message})`
    }
  }
}
