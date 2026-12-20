import { gunzipSync, inflateSync } from 'node:zlib'
import { cleanExtras, modelFromSource, novelAiSamplerFromLocal, type NovelAiCharacterPrompt, type NovelAiImageInfo } from '@shared/novelai'

// Reads the settings NovelAI saves inside its PNG pictures.
//
// A PNG file is a list of "chunks": a 4-byte length, a 4-letter type, the data and a
// checksum. NovelAI adds text chunks (tEXt) like "Description" (the prompt) and
// "Comment" (every setting, as JSON).
//
// Many sites and chat apps remove those text chunks when you upload a picture. So
// NovelAI ALSO hides the same text in the picture itself, in the lowest bit of each
// pixel's transparency ("stealth" metadata). You can't see it, but it survives as
// long as the picture isn't converted or resized. We read both, text chunks first.

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

interface Chunk {
  type: string
  data: Buffer
}

export function isPng(data: Uint8Array): boolean {
  return PNG_SIGNATURE.every((b, i) => data[i] === b)
}

function readChunks(png: Buffer): Chunk[] {
  const chunks: Chunk[] = []
  let at = 8
  while (at + 8 <= png.length) {
    const length = png.readUInt32BE(at)
    const type = png.toString('latin1', at + 4, at + 8)
    const start = at + 8
    if (start + length > png.length) break
    chunks.push({ type, data: png.subarray(start, start + length) })
    at = start + length + 4 // skip the checksum
    if (type === 'IEND') break
  }
  return chunks
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let c = 0xffffffff
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * Adds a text note to a PNG (an iTXt chunk, so any language fits), just before the
 * end of the file. The picture itself is not changed.
 */
export function writePngText(png: Buffer, keyword: string, text: string): Buffer {
  let at = 8
  let end = -1
  while (at + 8 <= png.length) {
    const length = png.readUInt32BE(at)
    if (png.toString('latin1', at + 4, at + 8) === 'IEND') {
      end = at
      break
    }
    at += 12 + length
  }
  if (end < 0) return png
  const body = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0, 0, 0, 0, 0]), Buffer.from(text, 'utf8')])
  const typeAndBody = Buffer.concat([Buffer.from('iTXt', 'latin1'), body])
  const chunk = Buffer.alloc(12 + body.length)
  chunk.writeUInt32BE(body.length, 0)
  typeAndBody.copy(chunk, 4)
  chunk.writeUInt32BE(crc32(typeAndBody), 8 + body.length)
  return Buffer.concat([png.subarray(0, end), chunk, png.subarray(end)])
}

/**
 * Reads the settings Forge, Automatic1111 and KoboldCpp write into a picture
 * ("parameters"): the prompt, then "Negative prompt: ...", then a line like
 * "Steps: 28, Sampler: Euler a, CFG scale: 5, Seed: 123, Size: 832x1216".
 */
export function infoFromParameters(text: string, source = 'Local picture'): NovelAiImageInfo | null {
  const lines = text.replace(/\r/g, '').split('\n')
  let settingsAt = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/(^|,\s*)Steps:\s*\d+/.test(lines[i])) {
      settingsAt = i
      break
    }
  }
  const head = settingsAt < 0 ? lines : lines.slice(0, settingsAt)
  const negAt = head.findIndex((l) => l.startsWith('Negative prompt:'))
  const prompt = (negAt < 0 ? head : head.slice(0, negAt)).join('\n').trim()
  const negativePrompt = negAt < 0 ? '' : head.slice(negAt).join('\n').replace(/^Negative prompt:\s*/, '').trim()
  if (!prompt) return null
  const settings: Record<string, string> = {}
  if (settingsAt >= 0)
    for (const part of lines[settingsAt].split(/,\s*(?=[A-Za-z][\w ]*:)/)) {
      const colon = part.indexOf(':')
      if (colon > 0) settings[part.slice(0, colon).trim().toLowerCase()] = part.slice(colon + 1).trim()
    }
  const size = /^(\d+)\s*x\s*(\d+)$/.exec(settings.size ?? '')
  const number = (v: string | undefined, fallback: number) => {
    const n = Number(v)
    return v !== undefined && Number.isFinite(n) ? n : fallback
  }
  const seed = number(settings.seed, NaN)
  return {
    prompt,
    negativePrompt,
    characters: [],
    useCoords: false,
    seed: Number.isInteger(seed) && seed >= 0 && seed <= 4_294_967_295 ? seed : null,
    width: size ? Number(size[1]) : 832,
    height: size ? Number(size[2]) : 1216,
    steps: Math.round(number(settings.steps, 28)),
    scale: number(settings['cfg scale'], 5),
    cfgRescale: 0,
    sampler: novelAiSamplerFromLocal(settings.sampler ?? ''),
    noiseSchedule: 'karras',
    model: null,
    source: settings.model ? `${source} (${settings.model})` : source
  }
}

/** The text chunks (tEXt, zTXt, iTXt) as keyword → text. */
export function readPngText(png: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { type, data } of readChunks(png)) {
    try {
      if (type === 'tEXt') {
        const zero = data.indexOf(0)
        if (zero > 0) out[data.toString('latin1', 0, zero)] = data.toString('utf8', zero + 1)
      } else if (type === 'zTXt') {
        const zero = data.indexOf(0)
        if (zero > 0) out[data.toString('latin1', 0, zero)] = inflateSync(data.subarray(zero + 2)).toString('utf8')
      } else if (type === 'iTXt') {
        // keyword \0 compressed-flag method language \0 translated-keyword \0 text
        const zero = data.indexOf(0)
        if (zero <= 0) continue
        const keyword = data.toString('latin1', 0, zero)
        const compressed = data[zero + 1] === 1
        const langEnd = data.indexOf(0, zero + 3)
        const transEnd = data.indexOf(0, langEnd + 1)
        if (langEnd < 0 || transEnd < 0) continue
        const body = data.subarray(transEnd + 1)
        out[keyword] = (compressed ? inflateSync(body) : body).toString('utf8')
      }
    } catch {
      // A broken chunk is skipped; the others may still be fine.
    }
  }
  return out
}

/**
 * Decodes the picture's pixels and returns only the transparency (alpha) values, in
 * the order the stealth reader needs. Works for 8-bit RGBA and grey+alpha PNGs that
 * are not interlaced, which is what NovelAI makes. Returns null for anything else.
 */
export function readAlpha(png: Buffer): { width: number; height: number; alpha: Uint8Array } | null {
  const chunks = readChunks(png)
  const header = chunks.find((c) => c.type === 'IHDR')?.data
  if (!header || header.length < 13) return null
  const width = header.readUInt32BE(0)
  const height = header.readUInt32BE(4)
  const bitDepth = header[8]
  const colorType = header[9]
  const interlace = header[12]
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 4)) return null
  if (width === 0 || height === 0 || width * height > 40_000_000) return null
  const channels = colorType === 6 ? 4 : 2
  const stride = width * channels
  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)))
  } catch {
    return null
  }
  if (raw.length < (stride + 1) * height) return null

  // Each row starts with a "filter" byte that says how its bytes were predicted
  // from their neighbours. Undo that to get the real values.
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const src = y * (stride + 1) + 1
    const row = y * stride
    const prev = row - stride
    for (let x = 0; x < stride; x++) {
      const value = raw[src + x]
      const left = x >= channels ? pixels[row + x - channels] : 0
      const up = y > 0 ? pixels[prev + x] : 0
      const upLeft = y > 0 && x >= channels ? pixels[prev + x - channels] : 0
      let out: number
      switch (filter) {
        case 0: out = value; break
        case 1: out = value + left; break
        case 2: out = value + up; break
        case 3: out = value + ((left + up) >> 1); break
        case 4: {
          const p = left + up - upLeft
          const pa = Math.abs(p - left)
          const pb = Math.abs(p - up)
          const pc = Math.abs(p - upLeft)
          out = value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)
          break
        }
        default:
          return null
      }
      pixels[row + x] = out & 0xff
    }
  }

  const alpha = new Uint8Array(width * height)
  for (let i = 0; i < width * height; i++) alpha[i] = pixels[i * channels + channels - 1]
  return { width, height, alpha }
}

/**
 * Reads the stealth text hidden in the transparency channel. The bits are read
 * column by column (top to bottom, then the next column), one bit per pixel:
 *   15 bytes  "stealth_pnginfo" (plain) or "stealth_pngcomp" (gzip-compressed)
 *   32 bits   how many bits of data follow
 *   the data  JSON text
 */
export function readStealth(png: Buffer): string | null {
  const decoded = readAlpha(png)
  if (!decoded) return null
  const { width, height, alpha } = decoded
  const total = width * height
  const bitAt = (n: number): number => {
    const x = Math.floor(n / height)
    const y = n % height
    return alpha[y * width + x] & 1
  }
  const readBytes = (fromBit: number, count: number): Buffer => {
    const out = Buffer.alloc(count)
    for (let i = 0; i < count; i++) {
      let byte = 0
      for (let b = 0; b < 8; b++) byte = (byte << 1) | bitAt(fromBit + i * 8 + b)
      out[i] = byte
    }
    return out
  }
  const MAGIC = 15 * 8
  if (total < MAGIC + 32) return null
  const magic = readBytes(0, 15).toString('latin1')
  if (magic !== 'stealth_pnginfo' && magic !== 'stealth_pngcomp') return null
  let bits = 0
  for (let b = 0; b < 32; b++) bits = bits * 2 + bitAt(MAGIC + b)
  if (bits <= 0 || bits % 8 !== 0 || MAGIC + 32 + bits > total) return null
  const data = readBytes(MAGIC + 32, bits / 8)
  try {
    return (magic === 'stealth_pngcomp' ? gunzipSync(data) : data).toString('utf8')
  } catch {
    return null
  }
}

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

type Json = Record<string, unknown>

function asObject(v: unknown): Json | null {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Json
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Json) : null
    } catch {
      return null
    }
  }
  return null
}

/** Turns NovelAI's text fields (Description, Comment, Source, ...) into settings we can reuse. */
export function infoFromText(text: Record<string, unknown>): NovelAiImageInfo | null {
  const comment = asObject(text.Comment)
  if (!comment) return null
  const v4 = asObject(comment.v4_prompt)
  const v4Neg = asObject(comment.v4_negative_prompt)
  const caption = asObject(v4?.caption)
  const negCaption = asObject(v4Neg?.caption)
  const charCaptions = Array.isArray(caption?.char_captions) ? caption!.char_captions : []
  const negCharCaptions = Array.isArray(negCaption?.char_captions) ? negCaption!.char_captions : []

  const characters: NovelAiCharacterPrompt[] = charCaptions.map((c, i) => {
    const o = asObject(c) ?? {}
    const centers = Array.isArray(o.centers) ? o.centers : []
    const center = asObject(centers[0]) ?? {}
    const neg = asObject(negCharCaptions[i]) ?? {}
    return {
      prompt: str(o.char_caption),
      negativePrompt: str(neg.char_caption),
      x: num(center.x, 0.5),
      y: num(center.y, 0.5)
    }
  })

  const prompt = str(caption?.base_caption) || str(comment.prompt) || str(text.Description)
  const negativePrompt = str(negCaption?.base_caption) || str(comment.uc)
  if (!prompt) return null
  const source = str(text.Source)
  const seed = typeof comment.seed === 'number' && Number.isFinite(comment.seed) ? comment.seed : null
  return {
    prompt,
    negativePrompt,
    characters,
    useCoords: v4?.use_coords === true,
    seed,
    width: num(comment.width, 832),
    height: num(comment.height, 1216),
    steps: num(comment.steps, 28),
    scale: num(comment.scale, 5),
    cfgRescale: num(comment.cfg_rescale, 0),
    sampler: str(comment.sampler) || 'k_euler_ancestral',
    noiseSchedule: str(comment.noise_schedule) || 'karras',
    model: modelFromSource(source),
    source,
    extras: cleanExtras(comment)
  }
}

/**
 * Everything we can learn from a picture: its text chunks first, then the stealth
 * copy. Returns null if the picture has no NovelAI settings in it.
 */
export function readNovelAiInfo(data: Uint8Array): NovelAiImageInfo | null {
  if (!isPng(data)) return null
  const png = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const text = readPngText(png)
  const fromText = infoFromText(text)
  if (fromText) return fromText
  if (text.parameters) {
    const fromParameters = infoFromParameters(text.parameters)
    if (fromParameters) return fromParameters
  }
  const stealth = readStealth(png)
  const parsed = stealth ? asObject(stealth) : null
  return parsed ? infoFromText(parsed) : null
}
