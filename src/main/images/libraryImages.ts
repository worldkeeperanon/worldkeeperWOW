import { existsSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CharacterLora, ImageKind, ImageUpload, ImageView } from '@shared/types'
import { cleanLora } from '@shared/lora'
import { readJson, writeFileAtomic } from '../fileUtils'
import { checkImage, cleanFileName, IMAGE_ID_PATTERN, libraryImageUrl } from './imageFiles'
import { cleanExpressionLabel } from '@shared/expressions'
import { cleanOutfitLabel } from '@shared/outfits'

/** One picture in the library, as saved in Images\images.json. */
export interface LibraryImage {
  id: string
  /** The library persona it belongs to. */
  ownerId: string
  kind: ImageKind
  label: string
  /** The outfit it shows. Missing in files saved before outfits existed = the usual look. */
  outfit?: string
  /** The file inside the Images folder: <id>.<ext>. */
  file: string
  fileName: string
  bytes: number
  createdAt: string
  deletedAt: string | null
}

/**
 * Pictures of your library personas.
 *
 *   %APPDATA%\Worldkeeper\Images\
 *     images.json            the list: who each picture belongs to, its kind, ...
 *     <picture id>.png       the pictures themselves, named by id
 *
 * Files are named by a random id, never by the name you gave them, so two pictures
 * called "portrait.png" can't overwrite each other and a name can't point outside
 * the folder. Deleting a picture only marks it deleted (Recently deleted); the file
 * is removed when you delete it forever.
 */
export class LibraryImageStore {
  private images: LibraryImage[] = []
  /** Each persona's LoRA for local pictures, by persona id. */
  private loras: Record<string, CharacterLora> = {}

  constructor(private readonly folder: string) {}

  private get manifest(): string {
    return join(this.folder, 'images.json')
  }

  async load(): Promise<void> {
    if (!existsSync(this.manifest)) return
    try {
      const raw = await readJson<{ images?: unknown; loras?: unknown }>(this.manifest)
      this.images = (Array.isArray(raw.images) ? raw.images : []).filter(isLibraryImage)
      this.loras = {}
      if (raw.loras && typeof raw.loras === 'object')
        for (const [id, value] of Object.entries(raw.loras as Record<string, unknown>)) {
          try {
            const lora = cleanLora(value)
            if (lora) this.loras[id] = lora
          } catch {
            // A broken entry is dropped.
          }
        }
    } catch (error) {
      console.warn('Images\\images.json could not be read; starting with no library pictures.', error)
    }
  }

  /** The owner's pictures, oldest first. Deleted ones only if asked. */
  list(ownerId: string, includeDeleted = false): LibraryImage[] {
    return this.images.filter((i) => i.ownerId === ownerId && (includeDeleted || !i.deletedAt))
  }

  listDeleted(): LibraryImage[] {
    return this.images.filter((i) => i.deletedAt)
  }

  get(id: string): LibraryImage | null {
    return this.images.find((i) => i.id === id) ?? null
  }

  require(id: string, ownerId?: string): LibraryImage {
    const image = this.get(id)
    if (!image || (ownerId !== undefined && image.ownerId !== ownerId)) throw new Error('That picture no longer exists.')
    return image
  }

  /** Where a picture's file is on disk, or null for an unknown or malformed id. */
  filePath(id: string): string | null {
    if (!IMAGE_ID_PATTERN.test(id)) return null
    const image = this.get(id)
    return image ? join(this.folder, image.file) : null
  }

  /** Checks and saves new pictures. Nothing is saved if any of them is not a usable picture. */
  async add(ownerId: string, uploads: ImageUpload[]): Promise<LibraryImage[]> {
    const checked = uploads.map((u) => ({ upload: u, type: checkImage(u.name, u.data) }))
    await fs.mkdir(this.folder, { recursive: true })
    const added: LibraryImage[] = []
    for (const { upload, type } of checked) {
      const id = randomUUID()
      const file = `${id}.${type.ext}`
      await fs.writeFile(join(this.folder, file), upload.data)
      added.push({
        id,
        ownerId,
        kind: 'gallery',
        label: '',
        file,
        fileName: cleanFileName(upload.name),
        bytes: upload.data.byteLength,
        createdAt: new Date().toISOString(),
        deletedAt: null
      })
    }
    this.images.push(...added)
    await this.write()
    return added
  }

  /** Tags a picture with an expression ("angry"), or clears the tag with an empty label. */
  async setLabel(id: string, label: string): Promise<LibraryImage> {
    const image = this.require(id)
    const clean = cleanExpressionLabel(label)
    image.label = clean
    image.kind = clean ? 'expression' : 'gallery'
    await this.write()
    return image
  }

  /** Marks a picture with an outfit, or clears it with ''. */
  async setOutfit(id: string, outfit: string): Promise<LibraryImage> {
    const image = this.require(id)
    image.outfit = cleanOutfitLabel(outfit)
    await this.write()
    return image
  }

  async markDeleted(id: string, deleted: boolean): Promise<LibraryImage> {
    const image = this.require(id)
    image.deletedAt = deleted ? new Date().toISOString() : null
    await this.write()
    return image
  }

  /** Deletes pictures forever, files included. */
  async purge(ids: string[]): Promise<void> {
    const gone = new Set(ids)
    for (const image of this.images.filter((i) => gone.has(i.id)))
      await fs.rm(join(this.folder, image.file), { force: true })
    this.images = this.images.filter((i) => !gone.has(i.id))
    await this.write()
  }

  view(image: LibraryImage): ImageView {
    return {
      id: image.id,
      url: libraryImageUrl(image.id),
      kind: image.kind,
      label: image.label,
      outfit: image.outfit ?? '',
      fileName: image.fileName,
      bytes: image.bytes,
      createdAt: image.createdAt,
      deletedAt: image.deletedAt
    }
  }

  /** A persona's LoRA, or null. */
  getLora(ownerId: string): CharacterLora | null {
    return this.loras[ownerId] ?? null
  }

  async setLora(ownerId: string, lora: CharacterLora | null): Promise<void> {
    if (lora) this.loras[ownerId] = lora
    else delete this.loras[ownerId]
    await this.write()
  }

  private async write(): Promise<void> {
    await fs.mkdir(this.folder, { recursive: true })
    await writeFileAtomic(this.manifest, JSON.stringify({ images: this.images, loras: this.loras }, null, 2))
  }
}

function isLibraryImage(value: unknown): value is LibraryImage {
  const i = value as Partial<LibraryImage> | null
  return (
    !!i &&
    typeof i.id === 'string' &&
    IMAGE_ID_PATTERN.test(i.id) &&
    typeof i.ownerId === 'string' &&
    typeof i.file === 'string' &&
    /^[0-9a-f-]+\.(png|jpg|gif|webp)$/i.test(i.file) &&
    (i.kind === 'gallery' || i.kind === 'expression')
  )
}
