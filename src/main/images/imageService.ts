import { readFile } from 'node:fs/promises'
import type {
  CharacterPortrait,
  DeletedPersonaItems,
  DeletedWorldImage,
  CharacterLora,
  GalleryView,
  ImageOwner,
  ImageUpload,
  LibraryPersona,
  WorldMemoryView
} from '@shared/types'
import { IMAGE_BATCH_MAX } from '@shared/validation'
import type { PersonaStore } from '../personas/personaStore'
import { libraryImageUrl } from './imageFiles'
import type { LibraryImageStore } from './libraryImages'
import type { WorldImageRepository } from './worldImages'

/**
 * One place for every picture action, whoever owns the picture:
 *  - a library persona ({ where: 'library' }): files in the app's Images folder,
 *    and the portrait choice saved on the persona in personas.json;
 *  - a character in the open universe ({ where: 'world' }): files in that universe's
 *    folder, and the portrait choice saved on the character in world.db.
 */
export class ImageService {
  constructor(
    private readonly personas: PersonaStore,
    private readonly library: LibraryImageStore,
    private readonly world: WorldImageRepository,
    private readonly hasOpenUniverse: () => boolean
  ) {}

  gallery(owner: ImageOwner): GalleryView {
    if (owner.where === 'world') return this.world.gallery(owner.id)
    this.requirePersona(owner.id)
    return {
      images: this.library.list(owner.id).map((i) => this.library.view(i)),
      portraitId: this.libraryPortraitId(owner.id),
      lora: this.library.getLora(owner.id)
    }
  }

  /** Sets or (with null) removes the LoRA a character's local pictures use. */
  async setLora(owner: ImageOwner, lora: CharacterLora | null): Promise<GalleryView> {
    if (owner.where === 'world') return this.world.setLora(owner.id, lora)
    this.requirePersona(owner.id)
    await this.library.setLora(owner.id, lora)
    return this.gallery(owner)
  }

  /** The LoRA of a character or persona, or null. */
  lora(owner: ImageOwner): CharacterLora | null {
    return owner.where === 'world' ? this.world.getLora(owner.id) : this.library.getLora(owner.id)
  }

  async add(owner: ImageOwner, uploads: ImageUpload[]): Promise<GalleryView> {
    if (!Array.isArray(uploads) || uploads.length === 0) return this.gallery(owner)
    if (uploads.length > IMAGE_BATCH_MAX) throw new Error(`Add at most ${IMAGE_BATCH_MAX} pictures at a time.`)
    if (owner.where === 'world') return this.world.add(owner.id, uploads)
    this.requirePersona(owner.id)
    const added = await this.library.add(owner.id, uploads)
    if (!this.libraryPortraitId(owner.id) && added.length) await this.personas.setPortrait(owner.id, added[0].id)
    return this.gallery(owner)
  }

  async setPortrait(owner: ImageOwner, imageId: string | null): Promise<GalleryView> {
    if (owner.where === 'world') return this.world.setPortrait(owner.id, imageId)
    if (imageId) {
      const image = this.library.require(imageId, owner.id)
      if (image.deletedAt) throw new Error('That picture is in Recently deleted.')
    }
    await this.personas.setPortrait(owner.id, imageId)
    return this.gallery(owner)
  }

  /** The file of one of the owner's pictures (not deleted), e.g. to read the settings saved in it. */
  async readFile(owner: ImageOwner, imageId: string): Promise<{ data: Uint8Array; fileName: string }> {
    const image = this.gallery(owner).images.find((i) => i.id === imageId)
    if (!image) throw new Error('That picture no longer exists.')
    const path = owner.where === 'world' ? this.world.filePath(imageId) : this.library.filePath(imageId)
    if (!path) throw new Error('That picture no longer exists.')
    return { data: new Uint8Array(await readFile(path)), fileName: image.fileName }
  }

  /** Tags one of the owner's pictures with an expression, or clears it with ''. */
  async setExpression(owner: ImageOwner, imageId: string, label: string): Promise<GalleryView> {
    if (typeof label !== 'string') throw new Error('The expression must be text.')
    if (owner.where === 'world') return this.world.setExpression(owner.id, imageId, label)
    const image = this.library.require(imageId, owner.id)
    if (image.deletedAt) throw new Error('That picture is in Recently deleted.')
    await this.library.setLabel(imageId, label)
    return this.gallery(owner)
  }

  /** Marks one of the owner's pictures with an outfit, or clears it with ''. */
  async setOutfit(owner: ImageOwner, imageId: string, outfit: string): Promise<GalleryView> {
    if (typeof outfit !== 'string') throw new Error('The outfit must be text.')
    if (owner.where === 'world') return this.world.setOutfit(owner.id, imageId, outfit)
    const image = this.library.require(imageId, owner.id)
    if (image.deletedAt) throw new Error('That picture is in Recently deleted.')
    await this.library.setOutfit(imageId, outfit)
    return this.gallery(owner)
  }

  /** Moves a picture to Recently deleted. If it was the portrait, the next picture takes its place. */
  async delete(owner: ImageOwner, imageId: string): Promise<GalleryView> {
    if (owner.where === 'world') return this.world.delete(owner.id, imageId)
    this.library.require(imageId, owner.id)
    await this.library.markDeleted(imageId, true)
    const persona = this.personas.getAny(owner.id)
    if (persona?.portraitImageId === imageId)
      await this.personas.setPortrait(owner.id, this.library.list(owner.id)[0]?.id ?? null)
    return this.gallery(owner)
  }

  async restore(owner: ImageOwner, imageId: string): Promise<GalleryView> {
    if (owner.where === 'world') return this.world.restore(owner.id, imageId)
    const image = this.library.require(imageId, owner.id)
    if (!image.deletedAt) throw new Error('That picture is not in Recently deleted.')
    await this.library.markDeleted(imageId, false)
    if (!this.libraryPortraitId(owner.id)) await this.personas.setPortrait(owner.id, imageId)
    return this.personas.get(owner.id) ? this.gallery(owner) : { images: [], portraitId: null }
  }

  async purge(owner: ImageOwner, imageId: string): Promise<void> {
    if (owner.where === 'world') return this.world.purge(owner.id, imageId)
    const image = this.library.require(imageId, owner.id)
    if (!image.deletedAt) throw new Error('Only pictures in Recently deleted can be deleted forever.')
    if (this.personas.getAny(owner.id)?.portraitImageId === imageId) await this.personas.setPortrait(owner.id, null)
    await this.library.purge([imageId])
  }

  /**
   * Called the first time a library persona is played in a universe (and by "Copy new
   * pictures from library"): copies its pictures into that universe. Returns how many.
   */
  copyLibraryToWorld(characterId: string, libraryId: string): number {
    const persona = this.personas.getAny(libraryId)
    if (!persona) return 0
    const images = this.library
      .list(libraryId)
      .map((image) => ({ image, path: this.library.filePath(image.id) }))
      .filter((i): i is { image: (typeof i)['image']; path: string } => i.path !== null)
    // The persona's LoRA comes along, unless the copy already has its own.
    const lora = this.library.getLora(libraryId)
    if (lora && !this.world.getLora(characterId)) this.world.setLora(characterId, lora)
    return this.world.copyFromLibrary(characterId, images, this.libraryPortraitId(libraryId))
  }

  /** A library persona with its portrait address filled in, for the UI. */
  withPortrait(persona: LibraryPersona): LibraryPersona {
    const id = this.libraryPortraitId(persona.id)
    return { ...persona, portraitUrl: id ? libraryImageUrl(id) : null }
  }

  /** Characters in the open universe who have a portrait, for chats. */
  worldPortraits(): CharacterPortrait[] {
    return this.world.portraits()
  }

  /** Deleted pictures of characters in the open universe, for World memory's Recently deleted. */
  worldDeleted(): DeletedWorldImage[] {
    return this.world.listDeleted()
  }

  /** The portrait address of a character in the open universe, or null. */
  characterPortraitUrl(characterId: string): string | null {
    return this.world.portraitUrl(characterId)
  }

  /** World memory with each character's portrait address filled in. */
  withCharacterPortraits(view: WorldMemoryView): WorldMemoryView {
    return { ...view, characters: view.characters.map((c) => ({ ...c, portraitUrl: this.world.portraitUrl(c.id) })) }
  }

  /** Everything in the Personas page's Recently deleted list. */
  listDeleted(): DeletedPersonaItems {
    const deletedPersonas = new Set(this.personas.listDeleted().map((p) => p.id))
    const images: DeletedPersonaItems['images'] = this.library
      .listDeleted()
      // A deleted persona's pictures come back with it, so they are not listed one by one.
      .filter((i) => !deletedPersonas.has(i.ownerId))
      .map((i) => ({
        owner: { where: 'library' as const, id: i.ownerId },
        ownerName: this.personas.getAny(i.ownerId)?.name ?? 'Unknown persona',
        image: this.library.view(i)
      }))
    if (this.hasOpenUniverse())
      for (const w of this.world.listDeleted())
        images.push({ owner: { where: 'world', id: w.characterId }, ownerName: w.characterName, image: w.image })
    return { personas: this.personas.listDeleted().map((p) => this.withPortrait(p)), images }
  }

  /** Deletes a persona in Recently deleted forever, with its library pictures. */
  async purgePersona(id: string): Promise<void> {
    await this.personas.purge(id)
    await this.library.purge(this.library.list(id, true).map((i) => i.id))
  }

  /** The persona's portrait, unless that picture is in Recently deleted or gone. */
  private libraryPortraitId(personaId: string): string | null {
    const id = this.personas.getAny(personaId)?.portraitImageId ?? null
    const image = id ? this.library.get(id) : null
    return image && !image.deletedAt && image.ownerId === personaId ? id : null
  }

  private requirePersona(id: string): void {
    this.personas.require(id)
  }
}
