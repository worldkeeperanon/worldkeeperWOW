import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { infoFromParameters, readNovelAiInfo, readPngText, writePngText } from '../src/main/novelai/pngMeta'
import { buildLocalRequest, generateLocalImage, getLocalInfo } from '../src/main/novelai/localClient'
import { NovelAiService } from '../src/main/novelai/novelaiService'
import { SettingsStore, type SecretBox } from '../src/main/settings/settingsStore'
import { buildComfyWorkflow, findLoraFile, generateComfyImage, getComfyInfo } from '../src/main/novelai/comfyClient'
import { cleanLora, parseLoraTags, stripLoraTags, withLora } from '../src/shared/lora'
import { cleanLocalUrl, novelAiSamplerFromLocal, type NovelAiJob } from '../src/shared/novelai'

const fakeSecrets: SecretBox = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(s).toString('base64'),
  decrypt: (s) => Buffer.from(s, 'base64').toString()
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function tinyPng(text: Record<string, string> = {}): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const extras = Object.entries(text).map(([k, v]) => chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(v)])))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    ...extras,
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const JOB: NovelAiJob = {
  model: 'nai-diffusion-5-full',
  prompt: '1girl, black hair, smile',
  negativePrompt: 'lowres',
  characters: [{ prompt: 'red eyes', negativePrompt: 'bad hands', x: 0.5, y: 0.5 }],
  useCoords: false,
  width: 832,
  height: 1216,
  steps: 28,
  scale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  seed: null,
  reference: null
}

describe('local picture addresses and names', () => {
  it('tidies a pasted address', () => {
    expect(cleanLocalUrl(' http://localhost:5001/v1/ ')).toBe('http://localhost:5001')
    expect(cleanLocalUrl('http://127.0.0.1:7860/sdapi/v1')).toBe('http://127.0.0.1:7860')
    expect(cleanLocalUrl('http://127.0.0.1:7860')).toBe('http://127.0.0.1:7860')
  })
  it('maps local sampler names to NovelAI ones', () => {
    expect(novelAiSamplerFromLocal('Euler a')).toBe('k_euler_ancestral')
    expect(novelAiSamplerFromLocal('DPM++ 2M Karras')).toBe('k_dpmpp_2m')
    expect(novelAiSamplerFromLocal('Something new')).toBe('k_euler_ancestral')
  })
})

describe('local picture requests', () => {
  it('puts character prompts into the one prompt and keeps the seed', () => {
    const body = buildLocalRequest(JOB, 42, { model: '', sampler: 'Euler a' })
    expect(body.prompt).toBe('1girl, black hair, smile, red eyes')
    expect(body.negative_prompt).toBe('lowres, bad hands')
    expect(body).toMatchObject({ width: 832, height: 1216, steps: 28, cfg_scale: 5, sampler_name: 'Euler a', seed: 42 })
    expect(body.override_settings).toBeUndefined()
  })
  it('asks for a model only when one is chosen', () => {
    const body = buildLocalRequest(JOB, 1, { model: 'illustrious.safetensors', sampler: 'Euler a' })
    expect(body.override_settings).toEqual({ sd_model_checkpoint: 'illustrious.safetensors' })
  })
})

describe('picture notes', () => {
  it('writes a note that can be read back as settings', () => {
    const png = writePngText(tinyPng(), 'parameters', 'cat girl, smile\nNegative prompt: lowres\nSteps: 20, Sampler: DPM++ 2M, CFG scale: 6.5, Seed: 99, Size: 1024x1024, Model: anime')
    expect(readPngText(png).parameters).toContain('cat girl')
    const info = readNovelAiInfo(png)!
    expect(info).toMatchObject({ prompt: 'cat girl, smile', negativePrompt: 'lowres', steps: 20, scale: 6.5, seed: 99, width: 1024, height: 1024, sampler: 'k_dpmpp_2m', model: null })
    expect(info.source).toContain('anime')
  })
  it('reads a prompt with several lines and no negative prompt', () => {
    const info = infoFromParameters('line one,\nline two\nSteps: 30, Seed: 5, Size: 832x1216')!
    expect(info.prompt).toBe('line one,\nline two')
    expect(info.negativePrompt).toBe('')
    expect(info.seed).toBe(5)
  })
  it('still prefers NovelAI settings when a picture has both', () => {
    const png = tinyPng({ Comment: JSON.stringify({ prompt: 'from novelai', seed: 3 }), parameters: 'from a1111\nSteps: 20' })
    expect(readNovelAiInfo(png)!.prompt).toBe('from novelai')
  })
})

describe('talking to a local picture program', () => {
  it('makes a picture and writes its settings into it', async () => {
    let sent: { url: string; body: Record<string, unknown> } | null = null
    const fake = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) }
      return new Response(JSON.stringify({ images: [tinyPng().toString('base64')], info: '{}' }))
    }) as unknown as typeof fetch
    const { png, seed } = await generateLocalImage({ ...JOB, seed: 7 }, { url: 'http://localhost:5001/v1', model: '', sampler: 'Euler a', fetch: fake })
    expect(sent!.url).toBe('http://localhost:5001/sdapi/v1/txt2img')
    expect(sent!.body.seed).toBe(7)
    expect(seed).toBe(7)
    expect(readNovelAiInfo(png)).toMatchObject({ prompt: '1girl, black hair, smile, red eyes', seed: 7, width: 832 })
  })
  it('keeps the notes the program wrote itself', async () => {
    const own = tinyPng({ parameters: 'their prompt\nSteps: 9' })
    const fake = (async () => new Response(JSON.stringify({ images: [own.toString('base64')] }))) as unknown as typeof fetch
    const { png } = await generateLocalImage(JOB, { url: 'http://x:1', model: '', sampler: 'Euler a', fetch: fake })
    expect(readPngText(png).parameters).toBe('their prompt\nSteps: 9')
  })
  it('explains a missing picture model', async () => {
    const fake = (async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch
    await expect(generateLocalImage(JOB, { url: 'http://x:1', model: '', sampler: 'Euler a', fetch: fake })).rejects.toThrow(/Image Gen tab/)
  })
  it('explains when the program is not running', async () => {
    const fake = (async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    await expect(generateLocalImage(JOB, { url: 'http://localhost:5001', model: '', sampler: 'Euler a', fetch: fake })).rejects.toThrow(/Is it running/)
  })
  it('lists models and samplers', async () => {
    const fake = (async (url: string) =>
      url.endsWith('loras')
        ? new Response('Not Found', { status: 404 })
        : new Response(JSON.stringify(url.endsWith('sd-models') ? [{ title: 'anime.gguf', model_name: 'anime' }] : [{ name: 'Euler a' }, { name: 'DPM++ 2M' }]))) as unknown as typeof fetch
    expect(await getLocalInfo({ url: 'http://localhost:5001', fetch: fake })).toEqual({ models: ['anime.gguf'], samplers: ['Euler a', 'DPM++ 2M'] })
  })
})

describe('choosing local pictures in Settings', () => {
  let dir: string
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'wk-local-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('starts on NovelAI and saves the local choice', async () => {
    const store = new SettingsStore(join(dir, 's.json'), fakeSecrets)
    expect(store.get().novelai.provider).toBe('novelai')
    expect(store.get().novelai.localUrl).toBe('http://localhost:5001')
    const saved = await store.update({ novelai: { provider: 'local', localUrl: 'http://127.0.0.1:7860/sdapi/v1/', localSampler: '' } })
    expect(saved.novelai).toMatchObject({ provider: 'local', localUrl: 'http://127.0.0.1:7860', localSampler: 'Euler a' })
    await expect(store.update({ novelai: { provider: 'other' as never } })).rejects.toThrow(/picture maker/)
    await expect(store.update({ novelai: { localUrl: 'not an address' } })).rejects.toThrow(/look like/)
  })

  it('makes pictures locally without a NovelAI token, and refuses references', async () => {
    const settings = new SettingsStore(join(dir, 's.json'), fakeSecrets)
    await settings.update({ novelai: { provider: 'local' } })
    const added: string[] = []
    const images = {
      gallery: () => ({ images: added.map((id) => ({ id })), portraitId: null }),
      add: async (_o: unknown, files: Array<{ name: string }>) => {
        added.push(files[0].name)
        return { images: added.map((id) => ({ id })), portraitId: null }
      }
    }
    let url = ''
    const service = new NovelAiService({
      settings,
      images: images as never,
      personas: {} as never,
      worldCharacter: () => null,
      backgrounds: null as never,
      stream: async () => ({ text: '', finishReason: null, stopped: false }),
      fetch: (async (u: string) => {
        url = u
        return new Response(JSON.stringify({ images: [tinyPng().toString('base64')] }))
      }) as unknown as typeof fetch
    })
    const result = await service.generate({ where: 'library', id: 'p' }, { ...JOB, model: 'anything', seed: 3 }, { label: '', setPortrait: false })
    expect(url).toBe('http://localhost:5001/sdapi/v1/txt2img')
    expect(result.seed).toBe(3)
    expect(added[0]).toBe('local-portrait-3.png')
    await expect(
      service.generateCg({ ...JOB, reference: { image: tinyPng(), mode: 'character', strength: 1 } })
    ).rejects.toThrow(/only work with NovelAI/)
  })
})

describe('LoRA tags in prompts', () => {
  it('adds a character LoRA once, with its trigger words', () => {
    const lora = { name: 'liesel_hartwell.safetensors', strength: 0.8, trigger: 'liesel_hartwell' }
    const p = withLora('1girl, smile', lora)
    expect(p).toBe('<lora:liesel_hartwell:0.8>, liesel_hartwell, 1girl, smile')
    expect(withLora(p, lora)).toBe(p)
  })
  it('takes tags out again', () => {
    expect(parseLoraTags('<lora:a:0.5>, 1girl, <lora:chars/b>')).toEqual({ prompt: '1girl', loras: [{ name: 'a', strength: 0.5 }, { name: 'chars/b', strength: 1 }] })
    expect(stripLoraTags('x, <lora:a:1>, y')).toBe('x, y')
  })
  it('checks what you type', () => {
    expect(cleanLora({ name: '  ' })).toBeNull()
    expect(cleanLora({ name: 'a', strength: 0.777 })).toEqual({ name: 'a', strength: 0.78, trigger: '' })
    expect(() => cleanLora({ name: '<evil>' })).toThrow()
    expect(() => cleanLora({ name: 'a', strength: 9 })).toThrow(/between/)
  })
})

describe('ComfyUI', () => {
  it('finds LoRA files by name, with or without folder and ending', () => {
    const files = ['styles/ink.safetensors', 'chars\\liesel_hartwell.safetensors', 'mira.pt']
    expect(findLoraFile('liesel_hartwell', files)).toBe('chars\\liesel_hartwell.safetensors')
    expect(findLoraFile('ink.safetensors', files)).toBe('styles/ink.safetensors')
    expect(findLoraFile('mira', files)).toBe('mira.pt')
    expect(findLoraFile('nobody', files)).toBeNull()
  })

  it('builds a workflow with LoRAs chained between the checkpoint and the prompts', () => {
    const flow = buildComfyWorkflow({ ...JOB, prompt: '<lora:a:0.7>, 1girl' }, 5, {
      model: 'anime.safetensors',
      sampler: 'euler_ancestral',
      scheduler: 'normal',
      loras: [{ file: 'a.safetensors', strength: 0.7 }, { file: 'b.safetensors', strength: 1 }]
    })
    expect(flow.positive.inputs.text).toBe('1girl, red eyes')
    expect(flow.negative.inputs.text).toBe('lowres, bad hands')
    expect(flow.lora1.inputs).toMatchObject({ lora_name: 'a.safetensors', model: ['checkpoint', 0], clip: ['checkpoint', 1] })
    expect(flow.lora2.inputs).toMatchObject({ model: ['lora1', 0], clip: ['lora1', 1] })
    expect(flow.positive.inputs.clip).toEqual(['lora2', 1])
    expect(flow.sampler.inputs).toMatchObject({ seed: 5, steps: 28, cfg: 5, model: ['lora2', 0] })
  })

  const objectInfo = (url: string) => {
    if (url.includes('CheckpointLoaderSimple')) return { CheckpointLoaderSimple: { input: { required: { ckpt_name: [['anime.safetensors', 'real.safetensors']] } } } }
    if (url.includes('LoraLoader')) return { LoraLoader: { input: { required: { lora_name: ['COMBO', { options: ['liesel_hartwell.safetensors'] }] } } } }
    return { KSampler: { input: { required: { sampler_name: [['euler', 'euler_ancestral']], scheduler: [['normal', 'karras']] } } } }
  }

  it('lists checkpoints, LoRAs, samplers and schedulers', async () => {
    const fake = (async (url: string) => new Response(JSON.stringify(objectInfo(url)))) as unknown as typeof fetch
    expect(await getComfyInfo({ url: 'http://127.0.0.1:8188/', fetch: fake })).toEqual({
      models: ['anime.safetensors', 'real.safetensors'],
      loras: ['liesel_hartwell.safetensors'],
      samplers: ['euler', 'euler_ancestral'],
      schedulers: ['normal', 'karras']
    })
  })

  it('queues the workflow, waits for it and fetches the picture', async () => {
    const calls: string[] = []
    let queued: any = null
    let polls = 0
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(url)
      if (url.includes('/object_info/')) return new Response(JSON.stringify(objectInfo(url)))
      if (url.endsWith('/prompt')) {
        queued = JSON.parse(String(init?.body))
        return new Response(JSON.stringify({ prompt_id: 'p1' }))
      }
      if (url.includes('/history/p1')) {
        polls++
        if (polls < 2) return new Response('{}')
        return new Response(JSON.stringify({ p1: { status: { status_str: 'success', completed: true }, outputs: { preview: { images: [{ filename: 'wk_001.png', subfolder: '', type: 'temp' }] } } } }))
      }
      if (url.includes('/view?')) return new Response(tinyPng())
      return new Response('?', { status: 404 })
    }) as unknown as typeof fetch
    const { png, seed } = await generateComfyImage(
      { ...JOB, prompt: '<lora:liesel_hartwell:0.8>, liesel_hartwell, 1girl', seed: 11 },
      { url: 'http://127.0.0.1:8188', model: '', sampler: 'euler_ancestral', scheduler: 'normal', fetch: fake, pollMs: 1 }
    )
    expect(seed).toBe(11)
    expect(queued.prompt.checkpoint.inputs.ckpt_name).toBe('anime.safetensors')
    expect(queued.prompt.lora1.inputs.lora_name).toBe('liesel_hartwell.safetensors')
    expect(calls.some((c) => c.includes('/view?filename=wk_001.png') && c.includes('type=temp'))).toBe(true)
    // The LoRA stays in the saved prompt, so an expression pack keeps using it.
    expect(readNovelAiInfo(png)!.prompt).toContain('<lora:liesel_hartwell:0.8>')
  })

  it('says which LoRA is missing', async () => {
    const fake = (async (url: string) => new Response(JSON.stringify(objectInfo(url)))) as unknown as typeof fetch
    await expect(
      generateComfyImage({ ...JOB, prompt: '<lora:nobody:1>, x' }, { url: 'http://h:1', model: 'm', sampler: 'euler', scheduler: 'normal', fetch: fake, pollMs: 1 })
    ).rejects.toThrow(/no LoRA called "nobody"/)
  })

  it('passes on ComfyUI errors', async () => {
    const fake = (async (url: string) => {
      if (url.endsWith('/prompt')) return new Response(JSON.stringify({ prompt_id: 'p2' }))
      return new Response(JSON.stringify({ p2: { status: { status_str: 'error', messages: [['execution_error', { exception_message: 'CUDA out of memory' }]] } } }))
    }) as unknown as typeof fetch
    await expect(
      generateComfyImage(JOB, { url: 'http://h:1', model: 'm', sampler: 'euler', scheduler: 'normal', fetch: fake, pollMs: 1 })
    ).rejects.toThrow(/out of memory/)
  })
})

describe('NovelAI and LoRAs', () => {
  it('takes LoRA tags out before sending to NovelAI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wk-nai-lora-'))
    try {
      const settings = new SettingsStore(join(dir, 's.json'), fakeSecrets)
      await settings.update({ novelai: { token: 'pst-x' } })
      let body: any = null
      const service = new NovelAiService({
        settings,
        images: {} as never,
        personas: {} as never,
        worldCharacter: () => null,
        backgrounds: null as never,
        stream: async () => ({ text: '', finishReason: null, stopped: false }),
        fetch: (async (_u: string, init: RequestInit) => {
          body = JSON.parse(String(init.body))
          return new Response(tinyPng())
        }) as unknown as typeof fetch
      })
      await service.generateCg({ ...JOB, prompt: '<lora:mira:1>, mira_vale, 1girl' })
      expect(body.input).toBe('mira_vale, 1girl')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
