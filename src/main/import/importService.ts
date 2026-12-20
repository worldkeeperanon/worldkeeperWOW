import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename } from 'node:path'
import type { ImportConfirm, ImportPreview, ImportResult, MemoryFields, MemoryKind } from '@shared/types'
import type { UniverseManager } from '../universes/universeManager'
import { MemoryRepository } from '../memory/memoryRepository'
import { parseImportFile, type ParsedImport } from './cardParser'

const MAX_FILE_BYTES = 30 * 1024 * 1024

interface Pending {
  universeId: string
  fileName: string
  parsed: ParsedImport
}

/**
 * Importing a card or lorebook happens in two steps:
 *  1. preview(): the file is read and shown to you. Nothing is saved.
 *  2. confirm(): the entries you kept become suggestions in Memory review.
 * The narrator text (premise, style, opening) is filled into the Narrator form on
 * screen, so you can edit it and press Save yourself.
 */
export class ImportService {
  private readonly pending = new Map<string, Pending>()
  private readonly repo: MemoryRepository

  constructor(private readonly universes: UniverseManager) {
    this.repo = new MemoryRepository(() => universes.requireOpenDatabase())
  }

  async preview(filePath: string): Promise<ImportPreview> {
    const universeId = this.universes.openUniverseId
    if (!universeId) throw new Error('Open a universe first.')
    const stat = await fs.stat(filePath)
    if (stat.size > MAX_FILE_BYTES) throw new Error('That file is too big to be a character card or lorebook.')
    const fileName = basename(filePath)
    return this.previewBytes(fileName, await fs.readFile(filePath), universeId)
  }

  /** The same, for bytes already read (used by the tests). */
  previewBytes(fileName: string, bytes: Buffer, universeId = this.universes.openUniverseId): ImportPreview {
    if (!universeId) throw new Error('Open a universe first.')
    const parsed = parseImportFile(fileName, bytes)
    const token = randomUUID()
    this.pending.clear() // only the latest preview can be confirmed
    this.pending.set(token, { universeId, fileName, parsed })
    return {
      token,
      fileName,
      format: parsed.format,
      card: parsed.card,
      entries: parsed.entries.map(({ fields: _fields, ...e }, index) => ({ index, ...e })),
      suggestedCardUse: parsed.card && parsed.entries.length === 0 ? 'character' : 'world',
      earlierImports: this.repo.earlierImports()
    }
  }

  confirm(req: ImportConfirm): ImportResult {
    const pending = this.pending.get(req.token)
    if (!pending) throw new Error('This import has expired. Choose the file again.')
    // Isolation: a preview made in one universe can never be saved into another.
    if (pending.universeId !== this.universes.openUniverseId) {
      this.pending.delete(req.token)
      throw new Error('The universe changed since the file was read. Choose the file again.')
    }
    const { parsed, fileName } = pending
    const items: Array<{ kind: MemoryKind; fields: MemoryFields; excerpt: string }> = []

    if (parsed.card && req.cardUse === 'character') {
      const c = parsed.card
      const summary = [c.description, c.personality && `Personality: ${c.personality}`]
        .filter(Boolean)
        .join('\n\n')
        .replace(/\{\{char\}\}/gi, c.name)
      items.push({ kind: 'character', fields: { name: c.name, aliases: '', summary }, excerpt: c.description || c.name })
    }

    for (const choice of req.entries) {
      const entry = parsed.entries[choice.index]
      if (!entry || choice.kind === 'skip') continue
      const others = entry.keys.filter((k) => k.toLowerCase() !== entry.title.toLowerCase())
      if (choice.kind === 'lore') {
        items.push({
          kind: 'lore',
          fields: { title: entry.title, category: entry.fields?.category ?? '', keywords: entry.keys.join(', '), content: entry.content },
          excerpt: entry.content
        })
      } else if (choice.kind === 'character') {
        items.push({
          kind: 'character',
          fields: { name: entry.title, aliases: others.join(', '), summary: entry.content, original: entry.fields?.original ?? '' },
          excerpt: entry.content
        })
      } else if (choice.kind === 'location' || choice.kind === 'faction') {
        items.push({
          kind: choice.kind,
          fields: { name: entry.title, type: '', summary: entry.content, ...(entry.fields ?? {}) },
          excerpt: entry.content
        })
      } else {
        items.push(structuredItem(choice.kind, entry.title, entry.content, entry.fields))
      }
    }

    const replacing = req.replacesImportId
    if (replacing && !this.repo.earlierImports().some((i) => i.id === replacing))
      throw new Error('The earlier import to replace is no longer in this world. Choose again.')
    this.pending.delete(req.token)
    if (items.length === 0) return { suggestions: 0 }
    // The old file's facts go first, so the new ones don't land next to them.
    const removed = replacing ? this.repo.removeImportedFacts(replacing) : 0
    const suggestions = this.repo.addImportProposals(
      { fileName, format: parsed.format, rawJson: parsed.rawJson },
      items,
      !!replacing
    )
    return replacing ? { suggestions, removed } : { suggestions }
  }

  /** Called when the open universe changes. */
  clear(): void {
    this.pending.clear()
  }
}

/**
 * Relationships, events, world state and character knowledge need their own fields.
 * A Worldkeeper-tagged lorebook brings them; otherwise sensible ones are made from the
 * entry, and an entry that can't name both sides of a relationship stays lore.
 */
function structuredItem(
  kind: 'relationship' | 'event' | 'world_state' | 'knowledge',
  title: string,
  content: string,
  given: Record<string, string> | undefined
): { kind: MemoryKind; fields: MemoryFields; excerpt: string } {
  const f = given ?? {}
  const asLore = { kind: 'lore' as MemoryKind, fields: { title, category: '', keywords: '', content }, excerpt: content }
  switch (kind) {
    case 'relationship':
      if (!f.from || !f.to) return asLore
      return {
        kind,
        fields: { from: f.from, to: f.to, relation: f.relation ?? '', description: f.description ?? content },
        excerpt: content
      }
    case 'event':
      return {
        kind,
        fields: {
          title: f.title ?? title,
          when: f.when ?? '',
          where: f.where ?? '',
          participants: f.participants ?? '',
          description: f.description ?? content
        },
        excerpt: content
      }
    case 'world_state':
      return {
        kind,
        fields: { subject: f.subject ?? 'world', key: f.key ?? title, value: f.value ?? content },
        excerpt: content
      }
    case 'knowledge':
      if (!f.character) return asLore
      return {
        kind,
        fields: { character: f.character, about: f.about ?? '', belief: f.belief ?? content, accurate: f.accurate ?? '' },
        excerpt: content
      }
  }
}
