import { promises as fs } from 'node:fs'
import { join } from 'node:path'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Writes a file "atomically": first to a temporary file, then renames it over the
 * real one. If the app crashes halfway, the old file is still intact.
 * On Windows, antivirus or indexing can briefly lock a file, so we retry a few times.
 */
export async function writeFileAtomic(filePath: string, contents: string): Promise<void> {
  const tempPath = `${filePath}.tmp`
  await fs.writeFile(tempPath, contents, 'utf8')
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tempPath, filePath)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt < 5 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await sleep(50 * (attempt + 1))
        continue
      }
      throw error
    }
  }
}

export async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await fs.readFile(filePath, 'utf8')) as T
}

/** Total size of every file in a folder (and its subfolders), in bytes. */
export async function folderSize(folderPath: string): Promise<number> {
  let total = 0
  const entries = await fs.readdir(folderPath, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(folderPath, entry.name)
    if (entry.isDirectory()) total += await folderSize(full)
    else if (entry.isFile()) total += (await fs.stat(full)).size
  }
  return total
}
