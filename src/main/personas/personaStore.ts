import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { LibraryPersona, LibraryPersonaInput } from '@shared/types'
import { PERSONA_MAX, USER_NAME_MAX } from '@shared/validation'
import { readJson, writeFileAtomic } from '../fileUtils'

/**
 * Your persona library: the characters you play as, shared by every universe.
 * Saved in personas.json in the app's data folder, next to settings.json.
 *
 * Nothing about any world is stored here. When you play a persona in a universe,
 * ChatRepository copies it into that universe's own database, and the copy is
 * what the story uses from then on.
 */
export class PersonaStore {
  private personas: LibraryPersona[] = []

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    if (!existsSync(this.filePath)) return
    try {
      const raw = await readJson<{ personas?: unknown }>(this.filePath)
      const list = Array.isArray(raw.personas) ? raw.personas : []
      this.personas = list.filter(isPersona)
    } catch (error) {
      console.warn('personas.json could not be read; starting with no personas.', error)
    }
  }

  /** Your personas, not counting the ones in Recently deleted. */
  list(): LibraryPersona[] {
    return this.personas.filter((p) => !p.deletedAt).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }

  /** A persona that is not deleted. */
  get(id: string): LibraryPersona | null {
    return this.personas.find((p) => p.id === id && !p.deletedAt) ?? null
  }

  /** A persona even if it is in Recently deleted (for showing names of deleted things). */
  getAny(id: string): LibraryPersona | null {
    return this.personas.find((p) => p.id === id) ?? null
  }

  /** Personas in Recently deleted, most recently deleted first. */
  listDeleted(): LibraryPersona[] {
    return this.personas.filter((p) => p.deletedAt).sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''))
  }

  require(id: string): LibraryPersona {
    const persona = this.get(id)
    if (!persona) throw new Error('That persona is no longer in your library.')
    return persona
  }

  async save(input: LibraryPersonaInput): Promise<LibraryPersona> {
    const name = input.name.trim()
    const description = input.description.trim()
    if (!name) throw new Error('Give your persona a name.')
    if (name.length > USER_NAME_MAX) throw new Error(`Persona names can be at most ${USER_NAME_MAX} characters.`)
    if (description.length > PERSONA_MAX)
      throw new Error(`Descriptions can be at most ${PERSONA_MAX.toLocaleString('en')} characters.`)
    const clash = this.findClash(name, input.id)
    if (clash) throw new Error(`You already have a persona called "${clash.name}".`)

    const now = new Date().toISOString()
    let saved: LibraryPersona
    if (input.id) {
      const existing = this.require(input.id)
      saved = { ...existing, name, description, updatedAt: now }
      this.personas = this.personas.map((p) => (p.id === saved.id ? saved : p))
    } else {
      saved = { id: randomUUID(), name, description, createdAt: now, updatedAt: now }
      this.personas.push(saved)
    }
    await this.write()
    return saved
  }

  /**
   * Moves a persona to Recently deleted, pictures and all (they stay where they are,
   * so restoring brings everything back). Its copies inside universes are kept.
   */
  async delete(id: string): Promise<void> {
    const persona = this.require(id)
    this.replace({ ...persona, deletedAt: new Date().toISOString() })
    await this.write()
  }

  /** Brings a persona back from Recently deleted. */
  async restore(id: string): Promise<LibraryPersona> {
    const persona = this.getAny(id)
    if (!persona?.deletedAt) throw new Error('That persona is not in Recently deleted.')
    const clash = this.findClash(persona.name, id)
    if (clash) throw new Error(`You have another persona called "${clash.name}" now. Rename it first, then restore this one.`)
    const restored = { ...persona, deletedAt: null }
    this.replace(restored)
    await this.write()
    return restored
  }

  /** Removes a deleted persona for good. The caller deletes its pictures. */
  async purge(id: string): Promise<void> {
    const persona = this.getAny(id)
    if (!persona?.deletedAt) throw new Error('Only personas in Recently deleted can be deleted forever.')
    this.personas = this.personas.filter((p) => p.id !== id)
    await this.write()
  }

  /** Chooses which of the persona's library pictures is its portrait (null = none). */
  async setPortrait(id: string, imageId: string | null): Promise<void> {
    const persona = this.getAny(id)
    if (!persona) throw new Error('That persona is no longer in your library.')
    if ((persona.portraitImageId ?? null) === imageId) return
    this.replace({ ...persona, portraitImageId: imageId })
    await this.write()
  }

  private findClash(name: string, exceptId?: string): LibraryPersona | undefined {
    return this.personas.find((p) => p.id !== exceptId && !p.deletedAt && p.name.toLowerCase() === name.toLowerCase())
  }

  private replace(persona: LibraryPersona): void {
    this.personas = this.personas.map((p) => (p.id === persona.id ? persona : p))
  }

  private async write(): Promise<void> {
    // portraitUrl is only for the UI and is never saved.
    const saved = this.personas.map(({ portraitUrl: _ignored, ...rest }) => rest)
    await writeFileAtomic(this.filePath, JSON.stringify({ personas: saved }, null, 2))
  }
}

function isPersona(value: unknown): value is LibraryPersona {
  const p = value as Partial<LibraryPersona> | null
  return (
    !!p &&
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.description === 'string' &&
    typeof p.createdAt === 'string' &&
    typeof p.updatedAt === 'string'
  )
}
