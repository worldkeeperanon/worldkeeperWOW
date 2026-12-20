/**
 * Asks KoboldCpp how many tokens a text really is, with the model's own tokenizer.
 * Worldkeeper's own counts are estimates (about 3.5 characters per token), so Prompt
 * preview uses this when the server can answer. Other servers (OpenAI, LM Studio...)
 * have no such endpoint: then this returns null and the estimate is shown alone.
 */
export async function countTokensWithServer(baseUrl: string, apiKey: string | null, text: string): Promise<number | null> {
  let url: URL
  try {
    // KoboldCpp serves the OpenAI-style API under /v1 and its own API beside it.
    url = new URL(baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '') + '/api/extra/tokencount')
  } catch {
    return null
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ prompt: text }),
      signal: controller.signal
    })
    if (!response.ok) return null
    const data = (await response.json()) as { value?: unknown }
    return typeof data.value === 'number' && Number.isFinite(data.value) ? data.value : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
