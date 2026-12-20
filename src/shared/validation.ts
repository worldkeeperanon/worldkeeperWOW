export const NAME_MAX = 80
export const DESCRIPTION_MAX = 2000

/** Returns an error message, or null when the name/description are fine. */
export function validateUniverseFields(name: string, description: string): string | null {
  const trimmed = name.trim()
  if (trimmed.length === 0) return 'Please give the universe a name.'
  if (trimmed.length > NAME_MAX) return `Names can be at most ${NAME_MAX} characters.`
  if (description.length > DESCRIPTION_MAX)
    return `Descriptions can be at most ${DESCRIPTION_MAX} characters.`
  return null
}

// Chat (Milestone 2)
export const CHARACTER_NAME_MAX = 80
export const CONVERSATION_TITLE_MAX = 120
/** Longest director's note for a chat. */
export const DIRECTOR_NOTE_MAX = 1500
export const USER_NAME_MAX = 60

// Narrator (Milestone 4)
// 12,000 so a world character you take over as your persona (a long lorebook entry) still fits.
export const PERSONA_MAX = 12000
export const NARRATOR_TEXT_MAX = 12000

/** Pictures: the formats we accept and the largest file (20 MB). */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif']
/** How many pictures can be added in one go. */
export const IMAGE_BATCH_MAX = 50

/** Longest "Story so far" summary, in characters. */
export const SUMMARY_TEXT_MAX = 20_000
