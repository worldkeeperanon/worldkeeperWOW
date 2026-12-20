import { protocol } from 'electron'
import { promises as fs } from 'node:fs'
import { extname } from 'node:path'
import { IMAGE_ID_PATTERN, MIME_BY_EXT } from './imageFiles'

/**
 * Pictures are shown through a private address scheme instead of file paths:
 *
 *   wk-image://library/<picture id>              a library persona's picture
 *   wk-image://world/<universe id>/<picture id>  a picture in the OPEN universe
 *
 * The UI never sees or sends file paths. This handler looks the id up and serves
 * only files Worldkeeper itself saved. A picture from a universe that is not open
 * is refused, which keeps universes isolated here too.
 */
export const IMAGE_SCHEME = 'wk-image'

/** Must run before the app is ready. */
export function registerImageScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])
}

export interface ImageLookup {
  library: (id: string) => string | null
  world: (universeId: string, id: string) => string | null
}

export function handleImageProtocol(lookup: ImageLookup): void {
  protocol.handle(IMAGE_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const parts = url.pathname.split('/').filter(Boolean)
      let filePath: string | null = null
      if (url.hostname === 'library' && parts.length === 1 && IMAGE_ID_PATTERN.test(parts[0])) filePath = lookup.library(parts[0])
      else if (url.hostname === 'world' && parts.length === 2 && IMAGE_ID_PATTERN.test(parts[1]))
        filePath = lookup.world(parts[0], parts[1])
      if (!filePath) return new Response('Not found', { status: 404 })
      const data = await fs.readFile(filePath)
      const mime = MIME_BY_EXT[extname(filePath).slice(1).toLowerCase()] ?? 'application/octet-stream'
      // A picture's file never changes (a new picture gets a new id), so it can be cached.
      return new Response(data, { headers: { 'Content-Type': mime, 'Cache-Control': 'max-age=31536000, immutable' } })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
