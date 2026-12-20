import { IMAGE_MAX_BYTES } from '@shared/validation'

/**
 * Checks that a file really is a picture we support, by looking at its first bytes
 * (every format starts with a fixed "signature"). The file name's extension is not
 * trusted: a renamed .exe must never be accepted as a .png.
 *
 * Returns the extension we will save it with, and its MIME type for showing it.
 */
export function detectImage(data: Uint8Array): { ext: string; mime: string } | null {
  const starts = (...bytes: number[]) => bytes.every((b, i) => data[i] === b)
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { ext: 'png', mime: 'image/png' }
  if (starts(0xff, 0xd8, 0xff)) return { ext: 'jpg', mime: 'image/jpeg' }
  if (starts(0x47, 0x49, 0x46, 0x38)) return { ext: 'gif', mime: 'image/gif' }
  // WebP: "RIFF" .... "WEBP"
  if (starts(0x52, 0x49, 0x46, 0x46) && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50)
    return { ext: 'webp', mime: 'image/webp' }
  return null
}

export const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp'
}

/** Throws a readable error if the file can't be used as a picture. */
export function checkImage(name: string, data: Uint8Array): { ext: string; mime: string } {
  if (data.byteLength === 0) throw new Error(`"${name}" is empty.`)
  if (data.byteLength > IMAGE_MAX_BYTES)
    throw new Error(`"${name}" is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB. Try a smaller copy of the picture.`)
  const type = detectImage(data)
  if (!type) throw new Error(`"${name}" isn't a PNG, JPG, WebP or GIF picture.`)
  return type
}

/** A file name safe to show and store: no folders, at most 120 characters. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  return base.replace(/[\u0000-\u001f]/g, '').slice(0, 120) || 'picture'
}

/** Picture ids are random UUIDs; anything else is refused before it becomes a file path. */
export const IMAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The addresses the UI uses for pictures. They are served by the wk-image protocol (see imageProtocol.ts). */
export const libraryImageUrl = (id: string): string => `wk-image://library/${id}`
export const worldImageUrl = (universeId: string, id: string): string => `wk-image://world/${universeId}/${id}`
