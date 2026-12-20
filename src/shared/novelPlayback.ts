// Visual novel playback: how fast the typewriter shows text, and how long Auto
// mode waits on a page before turning to the next one. Speeds run from 1 to 10.

export const DEFAULT_TEXT_SPEED = 5
export const DEFAULT_AUTO_SPEED = 5

/** Characters shown per frame (about 60 frames a second). 10 = the whole page at once. */
const STEPS = [1, 1, 2, 2, 3, 4, 6, 9, 15, 100000]

export function revealStep(speed: number): number {
  const i = Math.round(Number.isFinite(speed) ? speed : DEFAULT_TEXT_SPEED)
  return STEPS[Math.min(10, Math.max(1, i)) - 1]
}

/**
 * Auto mode: how long a page of `chars` characters stays before the next one, in ms.
 * Longer pages stay longer, like reading time; a higher speed waits less.
 */
export function autoDelay(chars: number, speed: number): number {
  const s = Math.min(10, Math.max(1, Math.round(Number.isFinite(speed) ? speed : DEFAULT_AUTO_SPEED)))
  const reading = 900 + Math.max(0, chars) * 38
  return Math.max(400, Math.round(reading * (1.8 - s * 0.15)))
}
