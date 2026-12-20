import { foundationMigration } from './001_foundation'
import { chatMigration } from './002_chat'
import { confirmedDeletesMigration } from './003_confirmed_deletes'
import { memoryMigration } from './004_memory'
import { narratorMigration } from './005_narrator'
import { importsMigration } from './006_imports'
import { removedMemoriesMigration } from './007_removed_memories'
import { personasMigration } from './008_personas'
import { imagesMigration } from './009_images'
import { contextSummariesMigration } from './010_context_summaries'
import { worldLoreMigration } from './011_world_lore'
import { memoryVectorsMigration } from './012_memory_vectors'
import { backgroundsMigration } from './013_backgrounds'
import { storyThreadsMigration } from './014_story_threads'
import { bondsMigration } from './015_bonds'
import { cgsMigration } from './016_cgs'
import { checkpointsMigration } from './017_checkpoints'
import { deleteForeverMigration } from './018_delete_forever'
import { bookmarksMigration } from './019_bookmarks'
import { chatExtrasMigration } from './020_chat_extras'
import { replyLengthMigration } from './021_reply_length'
import { diariesMigration } from './022_diaries'
import { worldExtrasMigration } from './023_world_extras'
import { chaptersMigration } from './024_chapters'
import { spotlightOutfitsMigration } from './025_spotlight_outfits'
import { oneLorebookSourceMigration } from './026_one_lorebook_source'
import { narratorGenresMigration } from './027_narrator_genres'
import { characterLorasMigration } from './028_character_loras'

export interface Migration {
  version: number
  name: string
  sql: string
}

// Every change to the database layout gets a new numbered migration added to
// the END of this list. Never edit a migration that has already shipped:
// people's existing databases have already run it.
export const MIGRATIONS: Migration[] = [
  foundationMigration,
  chatMigration,
  confirmedDeletesMigration,
  memoryMigration,
  narratorMigration,
  importsMigration,
  removedMemoriesMigration,
  personasMigration,
  imagesMigration,
  contextSummariesMigration,
  worldLoreMigration,
  memoryVectorsMigration,
  backgroundsMigration,
  storyThreadsMigration,
  bondsMigration,
  cgsMigration,
  checkpointsMigration,
  deleteForeverMigration,
  bookmarksMigration,
  chatExtrasMigration,
  replyLengthMigration,
  diariesMigration,
  worldExtrasMigration,
  chaptersMigration,
  spotlightOutfitsMigration,
  oneLorebookSourceMigration,
  narratorGenresMigration,
  characterLorasMigration
]

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version
