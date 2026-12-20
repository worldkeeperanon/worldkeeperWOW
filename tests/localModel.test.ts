import { afterEach, beforeEach, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalModelManager } from '../src/main/search/localModel'

let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'worldkeeper-model-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('downloads the model files once and reports progress', async () => {
  const asked: string[] = []
  const fake = (async (url: string) => {
    asked.push(url)
    return new Response(`contents of ${url.split('/').pop()}`, { headers: { 'content-length': String(`contents of ${url.split('/').pop()}`.length) } })
  }) as unknown as typeof fetch
  const folder = join(dir, 'model')
  const models = new LocalModelManager(folder, fake)
  expect(models.current.status).toBe('missing')
  const seen: string[] = []
  models.onChange = (s) => seen.push(s.status)
  await models.download()
  expect(models.current.status).toBe('ready')
  expect(seen[0]).toBe('downloading')
  expect(readFileSync(join(folder, 'model.onnx'), 'utf8')).toBe('contents of model_quantized.onnx')
  expect(readdirSync(folder).sort()).toEqual(['model.onnx', 'tokenizer.json'])
  await models.download()
  expect(asked).toHaveLength(2) // not downloaded again
  expect(new LocalModelManager(folder, fake).current.status).toBe('ready')
})

it('leaves nothing half-written when the download fails', async () => {
  let calls = 0
  const fake = (async () => {
    calls++
    if (calls === 1) return new Response('{}')
    throw new Error('offline')
  }) as unknown as typeof fetch
  const folder = join(dir, 'model')
  const models = new LocalModelManager(folder, fake)
  await expect(models.download()).rejects.toThrow(/internet/)
  expect(models.current.status).toBe('error')
  expect(models.current.error).toMatch(/Keyword search is used/)
  expect(existsSync(join(folder, 'model.onnx'))).toBe(false)
  expect(existsSync(join(folder, 'model.onnx.part'))).toBe(false)
  expect(models.isInstalled()).toBe(false)
})
