// LoRAs in prompts.
//
// Worldkeeper writes a character's LoRA into the prompt the way Forge and
// Automatic1111 read it: <lora:file_name:0.8>. Forge uses it as it is; for ComfyUI
// the main process takes the tags out again and loads each LoRA in the recipe it
// sends; for NovelAI they are simply removed (NovelAI has no LoRAs).

import type { CharacterLora } from './types'

/** <lora:name> or <lora:name:0.8>. The name may hold folders ("chars/mira"). */
const LORA_TAG = /<lora:([^:>]+)(?::(-?\d+(?:\.\d+)?))?(?::[^>]*)?>/gi

export const DEFAULT_LORA_STRENGTH = 0.8

/** A LoRA file name without the folder slashes going the wrong way or the .safetensors ending. */
export function loraBaseName(name: string): string {
  return name
    .trim()
    .replace(/\\/g, '/')
    .replace(/\.(safetensors|ckpt|pt|bin)$/i, '')
}

/** The prompt tag for a LoRA: <lora:name:0.8>. */
export function loraTag(lora: Pick<CharacterLora, 'name' | 'strength'>): string {
  const strength = Math.round(lora.strength * 100) / 100
  return `<lora:${loraBaseName(lora.name)}:${strength}>`
}

/** What a character's LoRA adds to a prompt: its tag and its trigger words. */
export function loraPrompt(lora: CharacterLora | null | undefined): string {
  if (!lora || !lora.name.trim()) return ''
  return [loraTag(lora), lora.trigger.trim()].filter(Boolean).join(', ')
}

/** Adds a character's LoRA to a prompt, unless that LoRA is already in it. */
export function withLora(prompt: string, lora: CharacterLora | null | undefined): string {
  const extra = loraPrompt(lora)
  if (!extra) return prompt
  const have = parseLoraTags(prompt).loras.map((l) => loraBaseName(l.name).toLowerCase())
  if (have.includes(loraBaseName(lora!.name).toLowerCase())) return prompt
  return [extra, prompt.trim()].filter(Boolean).join(', ')
}

/** Takes the LoRA tags out of a prompt and lists them. */
export function parseLoraTags(prompt: string): { prompt: string; loras: Array<{ name: string; strength: number }> } {
  const loras: Array<{ name: string; strength: number }> = []
  const rest = prompt.replace(LORA_TAG, (_all, name: string, strength?: string) => {
    const n = Number(strength)
    loras.push({ name: name.trim(), strength: strength !== undefined && Number.isFinite(n) ? n : 1 })
    return ''
  })
  return { prompt: tidyCommas(rest), loras }
}

/** A prompt without LoRA tags (for NovelAI). */
export function stripLoraTags(prompt: string): string {
  return parseLoraTags(prompt).prompt
}

function tidyCommas(prompt: string): string {
  return prompt
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .join(', ')
}

/** Checks and tidies a LoRA typed in the pictures window. Null = no LoRA. */
export function cleanLora(input: unknown): CharacterLora | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim() : ''
  if (!name) return null
  if (name.length > 200 || /[<>:]/.test(name.replace(/^[a-z]:\\/i, ''))) throw new Error('A LoRA name is just its file name, like mira_vale.safetensors.')
  const strength = typeof o.strength === 'number' && Number.isFinite(o.strength) ? o.strength : DEFAULT_LORA_STRENGTH
  if (strength < -2 || strength > 2) throw new Error('LoRA strength must be between -2 and 2.')
  const trigger = typeof o.trigger === 'string' ? o.trigger.trim() : ''
  if (trigger.length > 300) throw new Error('Trigger words must be at most 300 characters.')
  return { name, strength: Math.round(strength * 100) / 100, trigger: trigger.replace(/[<>]/g, '') }
}
