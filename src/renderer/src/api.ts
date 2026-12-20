import type { Result } from '@shared/types'

/** The bridge exposed by the preload script. */
export const api = window.worldkeeper

/** Unwraps a Result from the main process, turning failures into normal errors. */
export async function call<T>(promise: Promise<Result<T>>): Promise<T> {
  const result = await promise
  if (!result.ok) throw new Error(result.error)
  return result.value
}
