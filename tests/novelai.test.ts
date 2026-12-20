import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync, deflateSync, gzipSync } from 'node:zlib'
import { readNovelAiInfo, readStealth } from '../src/main/novelai/pngMeta'
import { buildRequest, firstPngFromZip, generateImage, getAccount } from '../src/main/novelai/novelaiClient'
import { checkJob, cleanTagAnswer, NovelAiService } from '../src/main/novelai/novelaiService'
import { SettingsStore, type SecretBox } from '../src/main/settings/settingsStore'
import {
  freeOnOpus,
  modelFromSource,
  referenceCanvas,
  removeFaceTags,
  withExpression,
  type NovelAiJob
} from '../src/shared/novelai'
import type { GalleryView, ImageOwner, ImageUpload } from '../src/shared/types'

// ------------------------------------------------------------------ test helpers: tiny PNG and ZIP writers

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** An RGBA PNG. `alpha(x, y)` gives each pixel's transparency; rows use filter `filter`. */
function makePng(width: number, height: number, opts: { text?: Record<string, string>; alpha?: (x: number, y: number) => number; filter?: number } = {}): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const filter = opts.filter ?? 0
  const rows: Buffer[] = []
  let prev = Buffer.alloc(width * 4)
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(width * 4)
    for (let x = 0; x < width; x++) {
      row[x * 4] = (x * 7 + y) & 0xff
      row[x * 4 + 1] = (y * 3) & 0xff
      row[x * 4 + 2] = 90
      row[x * 4 + 3] = opts.alpha ? opts.alpha(x, y) : 255
    }
    const out = Buffer.alloc(width * 4)
    for (let i = 0; i < row.length; i++) {
      const left = i >= 4 ? row[i - 4] : 0
      out[i] = filter === 1 ? (row[i] - left) & 0xff : filter === 2 ? (row[i] - prev[i]) & 0xff : row[i]
    }
    rows.push(Buffer.concat([Buffer.from([filter]), out]))
    prev = row
  }
  const text = Object.entries(opts.text ?? {}).map(([k, v]) => chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(v, 'utf8')])))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...text,
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** Bits of the stealth payload, written column by column into the alpha channel. */
function stealthAlpha(json: string, width: number, height: number): (x: number, y: number) => number {
  const data = gzipSync(Buffer.from(json, 'utf8'))
  const bytes = Buffer.concat([Buffer.from('stealth_pngcomp', 'latin1'), (() => { const b = Buffer.alloc(4); b.writeUInt32BE(data.length * 8); return b })(), data])
  const bits: number[] = []
  for (const byte of bytes) for (let b = 7; b >= 0; b--) bits.push((byte >> b) & 1)
  if (bits.length > width * height) throw new Error('test picture too small')
  return (x, y) => {
    const n = x * height + y
    return 254 | (bits[n] ?? 1)
  }
}

function makeZip(files: Array<{ name: string; data: Buffer; deflate: boolean }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const body = f.deflate ? deflateRawSync(f.data) : f.data
    const name = Buffer.from(f.name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(f.deflate ? 8 : 0, 8)
    local.writeUInt32LE(crc32(f.data), 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(f.deflate ? 8 : 0, 10)
    central.writeUInt32LE(crc32(f.data), 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(f.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, body)
    centrals.push(central, name)
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const COMMENT = {
  prompt: '1girl, black hair, smile, {blush}, school uniform, very aesthetic, masterpiece',
  steps: 28,
  height: 1216,
  width: 832,
  scale: 6,
  cfg_rescale: 0.1,
  seed: 123456789,
  sampler: 'k_euler_ancestral',
  noise_schedule: 'karras',
  uc: 'lowres, bad anatomy',
  v4_prompt: {
    caption: {
      base_caption: 'school, classroom, very aesthetic, masterpiece',
      char_captions: [{ char_caption: 'girl, black hair, light smile, red eyes', centers: [{ x: 0.5, y: 0.5 }] }]
    },
    use_coords: false,
    use_order: true
  },
  v4_negative_prompt: { caption: { base_caption: 'lowres, bad anatomy', char_captions: [{ char_caption: 'extra arms', centers: [{ x: 0.5, y: 0.5 }] }] } }
}

// ------------------------------------------------------------------ reading pictures

describe('reading NovelAI pictures', () => {
  it('reads the settings from the text chunks', () => {
    const png = makePng(4, 4, { text: { Description: 'x', Source: 'NovelAI Diffusion V4.5 4BDE2A90', Comment: JSON.stringify(COMMENT) } })
    const info = readNovelAiInfo(png)!
    expect(info.prompt).toBe('school, classroom, very aesthetic, masterpiece')
    expect(info.characters).toEqual([{ prompt: 'girl, black hair, light smile, red eyes', negativePrompt: 'extra arms', x: 0.5, y: 0.5 }])
    expect(info.negativePrompt).toBe('lowres, bad anatomy')
    expect(info).toMatchObject({ seed: 123456789, width: 832, height: 1216, steps: 28, scale: 6, cfgRescale: 0.1, model: 'nai-diffusion-4-5-full' })
  })

  it('falls back to the plain prompt for pictures without V4 prompts', () => {
    const { v4_prompt, v4_negative_prompt, ...old } = COMMENT
    void v4_prompt
    void v4_negative_prompt
    const info = readNovelAiInfo(makePng(2, 2, { text: { Comment: JSON.stringify(old) } }))!
    expect(info.prompt).toContain('1girl, black hair')
    expect(info.characters).toEqual([])
    expect(info.model).toBeNull()
  })

  it('reads stealth settings hidden in the transparency when the text was removed', () => {
    const json = JSON.stringify({ Source: 'NovelAI Diffusion V5 81E2A1BD', Comment: JSON.stringify(COMMENT) })
    for (const filter of [0, 1, 2]) {
      const png = makePng(64, 80, { alpha: stealthAlpha(json, 64, 80), filter })
      expect(readStealth(png)).toBe(json)
      const info = readNovelAiInfo(png)!
      expect(info.seed).toBe(123456789)
      expect(info.model).toBe('nai-diffusion-5-full')
    }
  })

  it('returns null for pictures without NovelAI settings', () => {
    expect(readNovelAiInfo(makePng(8, 8))).toBeNull()
    expect(readNovelAiInfo(new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBeNull()
    expect(readNovelAiInfo(makePng(8, 8, { text: { Comment: 'not json' } }))).toBeNull()
  })

  it('knows models by their Source text', () => {
    expect(modelFromSource('NovelAI Diffusion V4.5 C02D4F98')).toBe('nai-diffusion-4-5-curated')
    expect(modelFromSource('NovelAI Diffusion V5 0ADF9AB7')).toBe('nai-diffusion-5-full')
    expect(modelFromSource('NovelAI Diffusion V4 1234')).toBe('nai-diffusion-4-full')
    expect(modelFromSource('Stable Diffusion XL')).toBeNull()
  })
})

// ------------------------------------------------------------------ expressions

describe('expression prompts', () => {
  it('removes face tags, emphasis included, and keeps everything else', () => {
    expect(removeFaceTags('1girl, {smile}, black hair, 1.3::blush::, [open mouth], school uniform')).toBe('1girl, black hair, school uniform')
  })

  it('puts the expression into the first character prompt', () => {
    const info = readNovelAiInfo(makePng(2, 2, { text: { Comment: JSON.stringify(COMMENT) } }))!
    const out = withExpression(info, 'angry, frown')
    expect(out.prompt).toBe('school, classroom, very aesthetic, masterpiece')
    expect(out.characters[0].prompt).toBe('girl, black hair, red eyes, angry, frown')
  })

  it('uses the main prompt when there are no character prompts', () => {
    const out = withExpression({ prompt: '1girl, smile, black hair', characters: [] }, 'sad, frown')
    expect(out.prompt).toBe('1girl, black hair, sad, frown')
    // before NovelAI's quality tags, which belong at the end
    expect(withExpression({ prompt: '1girl, smile, black hair, very aesthetic, masterpiece, no text', characters: [] }, 'sad').prompt).toBe(
      '1girl, black hair, sad, very aesthetic, masterpiece, no text'
    )
  })

  it('can make the expression stronger with NovelAI weight marks', () => {
    const out = withExpression({ prompt: '1boy, smile, cap, very aesthetic, masterpiece', characters: [] }, 'laughing, open mouth', 1.3)
    expect(out.prompt).toBe('1boy, cap, 1.3::laughing, open mouth ::, very aesthetic, masterpiece')
    // and a picture made that way can be the start of the next pack
    expect(removeFaceTags(out.prompt)).toBe('1boy, cap, very aesthetic, masterpiece')
  })
})

describe('remaking a picture keeps its fine-tuning switches', () => {
  it('reads Variety+, Decrisp and friends from the picture and sends them again', () => {
    const comment = { ...COMMENT, skip_cfg_above_sigma: 58, dynamic_thresholding: true, prefer_brownian: false, signed_hash: 'x', request_type: 'PromptGenerateRequest', weird: { a: 1 } }
    const info = readNovelAiInfo(makePng(2, 2, { text: { Comment: JSON.stringify(comment) } }))!
    expect(info.extras).toEqual({ skip_cfg_above_sigma: 58, dynamic_thresholding: true, prefer_brownian: false })
    const body = buildRequest({ ...JOB, extras: info.extras }, 1) as { parameters: Record<string, any> }
    expect(body.parameters.skip_cfg_above_sigma).toBe(58)
    expect(body.parameters.dynamic_thresholding).toBe(true)
    expect(body.parameters.prefer_brownian).toBe(false)
    expect(body.parameters.signed_hash).toBeUndefined()
  })

  it('keeps the usual values when there are none', () => {
    const body = buildRequest(JOB, 1) as { parameters: Record<string, any> }
    expect(body.parameters.skip_cfg_above_sigma).toBeNull()
    expect(body.parameters.dynamic_thresholding).toBe(false)
  })
})

// ------------------------------------------------------------------ requests

const JOB: NovelAiJob = {
  model: 'nai-diffusion-4-5-full',
  prompt: '1girl, black hair',
  negativePrompt: 'lowres',
  characters: [{ prompt: 'girl, happy', negativePrompt: '', x: 0.5, y: 0.5 }],
  useCoords: false,
  width: 832,
  height: 1216,
  steps: 28,
  scale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  seed: 42,
  reference: null
}

describe('NovelAI requests', () => {
  it('builds the V4 prompt structure', () => {
    const body = buildRequest(JOB, 42) as { input: string; model: string; action: string; parameters: Record<string, any> }
    expect(body).toMatchObject({ input: '1girl, black hair', model: 'nai-diffusion-4-5-full', action: 'generate' })
    expect(body.parameters).toMatchObject({ seed: 42, n_samples: 1, width: 832, height: 1216, qualityToggle: false })
    expect(body.parameters.v4_prompt.caption).toEqual({
      base_caption: '1girl, black hair',
      char_captions: [{ char_caption: 'girl, happy', centers: [{ x: 0.5, y: 0.5 }] }]
    })
    expect(body.parameters.v4_negative_prompt.caption.base_caption).toBe('lowres')
    expect(body.parameters.director_reference_images).toBeUndefined()
  })

  it('adds a character reference when asked', () => {
    const png = makePng(2, 2)
    const body = buildRequest({ ...JOB, reference: { image: png, mode: 'character', strength: 0.8 } }, 1) as { parameters: Record<string, any> }
    expect(body.parameters.director_reference_images).toEqual([png.toString('base64')])
    expect(body.parameters.director_reference_descriptions[0].caption.base_caption).toBe('character')
    expect(body.parameters.director_reference_strength_values).toEqual([0.8])
    expect(body.parameters.director_reference_secondary_strength_values).toEqual([0])
  })

  it('finds the picture in NovelAI\'s ZIP answer, stored or compressed', () => {
    const png = makePng(3, 3)
    for (const deflate of [false, true]) {
      const zip = makeZip([{ name: 'readme.txt', data: Buffer.from('hi'), deflate }, { name: 'image_0.png', data: png, deflate }])
      expect(firstPngFromZip(zip)?.equals(png)).toBe(true)
    }
    expect(firstPngFromZip(png)?.equals(png)).toBe(true)
    expect(firstPngFromZip(Buffer.from('nope, not a zip at all, sorry'))).toBeNull()
  })

  it('sends the token and reads the answer', async () => {
    const png = makePng(3, 3)
    let seen: { url: string; init: RequestInit } | null = null
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, init }
      return new Response(makeZip([{ name: 'image_0.png', data: png, deflate: true }]), { status: 200 })
    }) as unknown as typeof fetch
    const result = await generateImage({ ...JOB, seed: null }, { token: 'pst-abc', fetch: fakeFetch })
    expect(result.png.equals(png)).toBe(true)
    expect(seen!.url).toBe('https://image.novelai.net/ai/generate-image')
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe('Bearer pst-abc')
    expect(JSON.parse(seen!.init.body as string).parameters.seed).toBe(result.seed)
  })

  it('explains NovelAI errors', async () => {
    const answer = (status: number) => (async () => new Response('{"message":"nope"}', { status })) as unknown as typeof fetch
    await expect(generateImage(JOB, { token: 't', fetch: answer(401) })).rejects.toThrow(/did not accept your token/)
    await expect(generateImage(JOB, { token: 't', fetch: answer(402) })).rejects.toThrow(/subscription or more Anlas/)
    await expect(generateImage(JOB, { token: 't', fetch: answer(429) })).rejects.toThrow(/busy/)
  })

  it('reads the plan and Anlas', async () => {
    const fakeFetch = (async () =>
      Response.json({ tier: 3, active: true, trainingStepsLeft: { fixedTrainingStepsLeft: 9000, purchasedTrainingSteps: 500 } })) as unknown as typeof fetch
    expect(await getAccount({ token: 't', fetch: fakeFetch })).toEqual({ tier: 3, tierName: 'Opus', active: true, anlas: 9500 })
  })

  it('refuses jobs NovelAI would reject', () => {
    expect(() => checkJob({ ...JOB, model: 'gpt-image' })).toThrow(/Unknown NovelAI model/)
    expect(() => checkJob({ ...JOB, prompt: ' ' })).toThrow(/prompt/)
    expect(() => checkJob({ ...JOB, width: 830 })).toThrow(/multiples of 64/)
    expect(() => checkJob({ ...JOB, steps: 80 })).toThrow(/Steps/)
    expect(() => checkJob({ ...JOB, seed: -1 })).toThrow(/seed/)
    expect(() => checkJob({ ...JOB, reference: { image: makePng(2, 2), mode: 'character', strength: 3 } })).toThrow(/between 0 and 1/)
    expect(() => checkJob({ ...JOB, model: 'nai-diffusion-5-full', reference: { image: makePng(2, 2), mode: 'character', strength: 3 } })).not.toThrow()
    expect(() => checkJob(JOB)).not.toThrow()
  })

  it('knows what is free on Opus', () => {
    expect(freeOnOpus({ width: 832, height: 1216, steps: 28, reference: false })).toBe(true)
    expect(freeOnOpus({ width: 1024, height: 1536, steps: 28, reference: false })).toBe(false)
    expect(freeOnOpus({ width: 832, height: 1216, steps: 29, reference: false })).toBe(false)
    expect(freeOnOpus({ width: 832, height: 1216, steps: 28, reference: true })).toBe(false)
  })

  it('fits reference pictures the way each model wants', () => {
    expect(referenceCanvas('v5', 832, 1216)).toEqual({ width: 832, height: 1216, mode: 'cover' })
    expect(referenceCanvas('v5', 1000, 1000)).toEqual({ width: 1024, height: 1024, mode: 'cover' })
    expect(referenceCanvas('v4', 832, 1216)).toEqual({ width: 1024, height: 1536, mode: 'pad' })
    expect(referenceCanvas('v4', 1600, 900)).toEqual({ width: 1536, height: 1024, mode: 'pad' })
  })

  it('keeps only the tag line from the AI\'s answer', () => {
    expect(cleanTagAnswer('<think>hmm</think>\nSure! Here are the tags:\nTags: 1girl, long black hair, red eyes, school uniform.')).toBe(
      '1girl, long black hair, red eyes, school uniform'
    )
    expect(cleanTagAnswer('"1boy, white hair, blindfold"')).toBe('1boy, white hair, blindfold')
  })
})

// ------------------------------------------------------------------ token in settings

const fakeSecrets: SecretBox = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from([...s].reverse().join('')).toString('base64'),
  decrypt: (s) => [...Buffer.from(s, 'base64').toString()].reverse().join('')
}

describe('NovelAI settings', () => {
  let dir: string
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'wk-nai-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('never writes the token in plain text and never shows it to the UI', async () => {
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file, fakeSecrets)
    await store.load()
    expect(store.get().novelai.hasToken).toBe(false)
    const saved = await store.update({ novelai: { token: '  pst-secret-token ', steps: 23 } })
    expect(saved.novelai.hasToken).toBe(true)
    expect(saved.novelai.steps).toBe(23)
    expect(JSON.stringify(saved)).not.toContain('pst-secret')
    expect(readFileSync(file, 'utf8')).not.toContain('pst-secret')
    const reloaded = new SettingsStore(file, fakeSecrets)
    await reloaded.load()
    expect(reloaded.getNovelAiToken()).toBe('pst-secret-token')
    await reloaded.update({ novelai: { token: null } })
    expect(reloaded.getNovelAiToken()).toBeNull()
  })

  it('refuses unknown models and samplers', async () => {
    const store = new SettingsStore(join(dir, 's.json'), fakeSecrets)
    await expect(store.update({ novelai: { model: 'dall-e' } })).rejects.toThrow(/Unknown NovelAI model/)
    await expect(store.update({ novelai: { sampler: 'magic' } })).rejects.toThrow(/Unknown sampler/)
  })
})

// ------------------------------------------------------------------ the service

describe('NovelAiService', () => {
  it('saves a new picture to the gallery, tagged with its expression', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wk-nai-svc-'))
    try {
      const settings = new SettingsStore(join(dir, 's.json'), fakeSecrets)
      await settings.update({ novelai: { token: 'pst-x' } })
      const pics: Array<{ id: string; label: string; name: string }> = []
      let portrait: string | null = null
      const view = (): GalleryView => ({
        images: pics.map((p) => ({ id: p.id, url: `wk-image://library/${p.id}`, kind: p.label ? 'expression' : 'gallery', label: p.label, outfit: '', fileName: p.name, bytes: 1, createdAt: '', deletedAt: null })),
        portraitId: portrait
      })
      const images = {
        gallery: () => view(),
        add: async (_o: ImageOwner, uploads: ImageUpload[]) => {
          pics.push({ id: `id-${pics.length}`, label: '', name: uploads[0].name })
          return view()
        },
        setExpression: async (_o: ImageOwner, id: string, label: string) => {
          pics.find((p) => p.id === id)!.label = label
          return view()
        },
        setPortrait: async (_o: ImageOwner, id: string) => {
          portrait = id
          return view()
        }
      }
      const png = makePng(3, 3)
      const service = new NovelAiService({
        settings,
        images: images as never,
        personas: { get: () => ({ id: 'p', name: 'Mira', description: 'tall' }) } as never,
        worldCharacter: () => null,
        backgrounds: null as never,
        stream: async () => ({ text: '', finishReason: null, stopped: false }),
        fetch: (async () => new Response(makeZip([{ name: 'image_0.png', data: png, deflate: false }]))) as unknown as typeof fetch
      })
      const owner: ImageOwner = { where: 'library', id: 'p' }
      const result = await service.generate(owner, { ...JOB, seed: 7 }, { label: 'Angry', setPortrait: false })
      expect(result.seed).toBe(7)
      expect(pics[0]).toEqual({ id: 'id-0', label: 'angry', name: 'novelai-angry-7.png' })
      expect(portrait).toBeNull()
      await service.generate(owner, JOB, { label: '', setPortrait: true })
      expect(portrait).toBe('id-1')
      expect(service.characterText(owner)).toEqual({ name: 'Mira', description: 'tall' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('asks for a token before spending anything', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wk-nai-svc-'))
    try {
      const settings = new SettingsStore(join(dir, 's.json'), fakeSecrets)
      const service = new NovelAiService({
        settings,
        images: { gallery: () => ({ images: [], portraitId: null }) } as never,
        personas: {} as never,
        worldCharacter: () => null,
        backgrounds: null as never,
        stream: async () => ({ text: '', finishReason: null, stopped: false })
      })
      await expect(service.generate({ where: 'library', id: 'p' }, JOB, { label: '', setPortrait: false })).rejects.toThrow(/NovelAI token/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('same outfit (V5 "Prefer same outfit")', () => {
  const caption = (job: NovelAiJob) =>
    (buildRequest(job, 1) as { parameters: Record<string, any> }).parameters.director_reference_descriptions[0].caption.base_caption
  const ref = (mode: 'character' | 'character&style', sameOutfit?: boolean) => ({ image: makePng(2, 2), mode, strength: 1, sameOutfit })

  it('names the reference the way NovelAI does on V5', () => {
    const v5 = { ...JOB, model: 'nai-diffusion-5-full' }
    expect(caption({ ...v5, reference: ref('character', true) })).toBe('character_mainoutfit')
    expect(caption({ ...v5, reference: ref('character', false) })).toBe('character')
    expect(caption({ ...v5, reference: ref('character&style', true) })).toBe('character&style')
    expect(caption({ ...v5, reference: ref('character&style', false) })).toBe('character&style_anyoutfit')
  })

  it("keeps NovelAI's defaults when not chosen, and ignores it on V4.5", () => {
    expect(caption({ ...JOB, model: 'nai-diffusion-5-full', reference: ref('character') })).toBe('character')
    expect(caption({ ...JOB, model: 'nai-diffusion-4-5-full', reference: ref('character', true) })).toBe('character')
    expect(caption({ ...JOB, model: 'nai-diffusion-4-5-full', reference: ref('character&style', false) })).toBe('character&style')
  })

  it('refuses a strange outfit value', () => {
    expect(() => checkJob({ ...JOB, reference: { ...ref('character'), sameOutfit: 'yes' as unknown as boolean } })).toThrow('outfit')
  })
})

describe('several reference pictures (CGs)', () => {
  it('sends one entry per picture in every reference list', () => {
    const a = makePng(2, 2)
    const b = makePng(3, 3)
    const body = buildRequest(
      { ...JOB, reference: { image: a, mode: 'character', strength: 1 }, extraReferences: [{ image: b, mode: 'character&style', strength: 2 }] },
      1
    ) as { parameters: Record<string, any> }
    expect(body.parameters.director_reference_images).toEqual([Buffer.from(a).toString('base64'), Buffer.from(b).toString('base64')])
    expect(body.parameters.director_reference_descriptions.map((d: any) => d.caption.base_caption)).toEqual(['character', 'character&style'])
    expect(body.parameters.director_reference_strength_values).toEqual([1, 2])
    expect(body.parameters.director_reference_information_extracted).toEqual([1, 1])
    expect(body.parameters.director_reference_secondary_strength_values).toEqual([0, 0])
  })

  it('checks every extra picture', () => {
    expect(() => checkJob({ ...JOB, extraReferences: [{ image: new Uint8Array([1, 2, 3]), mode: 'character', strength: 0.5 }] })).toThrow()
  })
})
