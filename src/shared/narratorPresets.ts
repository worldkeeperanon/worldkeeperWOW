// Ready-made narrators, in two parts that combine:
//
//  * a WRITING STYLE (pick one): how the story is written, e.g. Visual novel or
//    Literary. Every universe starts with Classic storyteller.
//  * GENRE & MOOD (pick none, one or a few): what kind of story it is, e.g.
//    Slow-burn romance + Comedy. So a visual novel can be a slow-burn romance.
//
// Both are only text that goes into the narrator's prompt under "How to narrate",
// followed by your own notes. They live here in the code (not in the database), so
// improving one improves it in every universe that uses it. Genre lines are kept
// to one or two sentences each, so picking several costs very little context.

export interface NarratorPreset {
  id: string
  name: string
  /** One line shown on the card. */
  blurb: string
  /** What the AI is told. Empty only for "custom". */
  instructions: string
}

/** The writing style new universes start with. */
export const DEFAULT_PRESET_ID = 'classic'

/** "Your own style": no built-in text, only your notes (genres still apply). */
export const CUSTOM_PRESET_ID = 'custom'

/** At most this many genres at once; more would blur the story and cost context. */
export const MAX_GENRES = 3

/** Writing styles: how the story is written. Pick one. */
export const NARRATOR_PRESETS: NarratorPreset[] = [
  {
    id: 'classic',
    name: 'Classic storyteller',
    blurb: 'Balanced, vivid and fair. A good narrator for any world.',
    instructions: [
      'Narrate like a skilled novelist telling a story out loud: clear, vivid and easy to follow.',
      'Balance description, action and dialogue. Use concrete sensory details (sounds, smells, light, texture) instead of vague words.',
      "Characters have their own goals, moods and voices; let them act on their own, disagree and surprise, but stay true to who they are.",
      'Keep the world consistent with what has been established. Move the story forward each reply: something changes, is revealed or is asked.',
      'Replies are usually two to five paragraphs. End where the player can meaningfully react.'
    ].join(' ')
  },
  {
    id: 'visual-novel',
    name: 'Visual novel',
    blurb: 'Dialogue-first, short lines, expressive characters.',
    instructions: [
      'Narrate like a visual novel script: dialogue comes first and narration is short and to the point.',
      'Keep narration blocks to one to three sentences: where we are, what changes, how someone looks or reacts.',
      'Characters speak often, in short, natural lines that show their personality. Put a brief action or expression in brackets before their words when it matters, e.g. (She looks away, cheeks red).',
      'Each reply can hold several back-and-forth lines between characters.',
      'End on a line that invites the player to respond.'
    ].join(' ')
  },
  {
    id: 'game-master',
    name: 'Game master',
    blurb: 'Runs the world like a tabletop GM: choices, stakes, fair challenges.',
    instructions: [
      'Act as a fair, engaging tabletop game master. The world is a living setting the player explores and changes.',
      'Describe scenes clearly so the player knows what they can interact with: exits, people, objects, dangers.',
      'Present real choices and stakes. Risky actions can fail or succeed partly; describe the outcome honestly.',
      'Non-player characters have their own agendas and react to the player\'s reputation and past actions.',
      'Never decide for the player. When it helps, end with a short question such as "What do you do?"'
    ].join(' ')
  },
  {
    id: 'snappy',
    name: 'Short & snappy',
    blurb: 'Brief replies that keep the back-and-forth quick.',
    instructions: [
      'Keep replies short: usually one to three short paragraphs, or a few lines of dialogue.',
      'Say only what matters right now: the key detail, the reaction, the next beat. No long recaps or scene-setting.',
      'Let characters speak in quick, natural lines.',
      'End fast and hand the turn back to the player.'
    ].join(' ')
  },
  {
    id: 'literary',
    name: 'Literary',
    blurb: 'Rich prose, inner depth, subtext and beautiful imagery.',
    instructions: [
      'Narrate with literary prose: careful word choice, rhythm, metaphor and imagery that suits the world.',
      'Give scenes emotional depth and subtext; what characters do not say matters as much as what they do.',
      'Slow down for meaningful moments and let details carry mood and theme.',
      'Characters are complex and change over time.',
      'Avoid clichés and purple prose; beautiful, but always clear.'
    ].join(' ')
  },
  {
    id: CUSTOM_PRESET_ID,
    name: 'Your own style',
    blurb: 'No ready-made style. Only what you write in Your own notes.',
    instructions: ''
  }
]

/** Genre & mood: what kind of story it is. Pick up to MAX_GENRES; they mix. */
export const NARRATOR_GENRES: NarratorPreset[] = [
  {
    id: 'romance',
    name: 'Slow-burn romance',
    blurb: 'Tension, longing, glances and feelings that build over time.',
    instructions:
      'Romance builds slowly through small moments: glances, hesitation, what is almost said. Characters have their own walls and fears and warm up at a believable pace; let tension linger and never rush the relationship on the player\'s behalf.'
  },
  {
    id: 'comedy',
    name: 'Comedy',
    blurb: 'Witty, chaotic and playful, with great comic timing.',
    instructions:
      'Playful and witty with good comic timing: exaggerated quirks, running gags, banter and plans that go sideways. Jokes stay inside the world, and the story still moves forward between the laughs.'
  },
  {
    id: 'cozy',
    name: 'Cozy & warm',
    blurb: 'Slice of life, gentle humour, comfort and small joys.',
    instructions:
      'Warm slice of life: linger on food, weather, soft light and little rituals. Characters are kind at heart, conflict stays small and human, and the mood is safe and relaxed.'
  },
  {
    id: 'anime',
    name: 'Anime adventure',
    blurb: 'Big emotions, dramatic fights, rivals, friendship and hype.',
    instructions:
      'Energetic and dramatic like an action anime: vivid, readable fights with named techniques and real costs, big visible reactions, rivals, friendship and pushing past limits, with lighter slice-of-life beats between the serious arcs.'
  },
  {
    id: 'dark',
    name: 'Dark & grim',
    blurb: 'Harsh worlds, real consequences, morally grey people.',
    instructions:
      'The world is harsh and actions have lasting consequences: injuries linger, trust breaks, hope is rare and costly. Characters are morally grey. Prefer understatement to melodrama, and never soften outcomes just to be kind.'
  },
  {
    id: 'horror',
    name: 'Horror',
    blurb: 'Slow dread, the unseen, things that are not quite right.',
    instructions:
      'Build slow, creeping dread through small wrong details and the senses (sound, cold, darkness). The unseen is scarier than the shown, the threat follows consistent rules, and the horror is not explained too early.'
  },
  {
    id: 'mystery',
    name: 'Mystery & noir',
    blurb: 'Clues, secrets, suspects and a moody atmosphere.',
    instructions:
      'A mystery with a moody, observant voice: plant fair clues and red herrings, keep the hidden truth consistent, let characters lie or deflect for their own reasons, and never solve the case for the player.'
  },
  {
    id: 'thriller',
    name: 'Action thriller',
    blurb: 'Fast pacing, tension, chases and hard decisions under pressure.',
    instructions:
      'A fast-paced thriller: every scene has pressure, a clock or a threat. Enemies are competent and adapt, plans rarely survive unchanged, and tense moments end on a decision.'
  },
  {
    id: 'epic',
    name: 'Epic fantasy',
    blurb: 'Grand storytelling with history, legends and scale.',
    instructions:
      'Grand epic fantasy: the world feels old and deep, with history, legends, ruins and named places. Cultures and ranks speak differently, and oaths, wars and fates carry weight beside personal moments.'
  },
  {
    id: 'sci-fi',
    name: 'Sci-fi',
    blurb: 'Technology, space or cyberpunk, grounded in believable detail.',
    instructions:
      'Grounded science fiction: technology has rules, costs and side effects, and people live with it. Corporations, crews and factions shape who characters are. Use technical terms naturally without over-explaining.'
  }
]

/** The writing style with this id, or Classic storyteller. */
export function findPreset(id: string | null | undefined): NarratorPreset {
  return (
    NARRATOR_PRESETS.find((p) => p.id === id) ?? NARRATOR_PRESETS.find((p) => p.id === DEFAULT_PRESET_ID)!
  )
}

/** Known genre ids only, no repeats, in the order picked, at most MAX_GENRES. */
export function cleanGenreIds(ids: unknown): string[] {
  const list = Array.isArray(ids) ? ids : typeof ids === 'string' ? ids.split(',') : []
  const out: string[] = []
  for (const raw of list) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (NARRATOR_GENRES.some((g) => g.id === id) && !out.includes(id)) out.push(id)
  }
  return out.slice(0, MAX_GENRES)
}

/** The picked genres, in the order picked. */
export function findGenres(ids: unknown): NarratorPreset[] {
  return cleanGenreIds(ids).map((id) => NARRATOR_GENRES.find((g) => g.id === id)!)
}

/**
 * "How to narrate": the writing style, then the genres, then your own notes.
 * This exact text goes into the narrator's prompt (and is shown on the Narrator
 * page under "What the narrator is told"). Null when there is nothing to say.
 */
export function narrationStyleText(
  narrator: { presetId: string; genreIds?: string[]; style: string },
  fill: (t: string) => string = (t) => t
): string | null {
  const preset = findPreset(narrator.presetId)
  const genres = findGenres(narrator.genreIds ?? [])
  const notes = narrator.style.trim()
  const parts: string[] = []
  if (preset.instructions) parts.push(preset.instructions)
  if (genres.length === 1) parts.push(`Genre & mood: ${genres[0].instructions}`)
  else if (genres.length > 1)
    parts.push(`Genre & mood (blend these):\n${genres.map((g) => `- ${g.name}: ${g.instructions}`).join('\n')}`)
  if (notes) parts.push(parts.length ? `The user's own notes (these win if they differ):\n${fill(notes)}` : fill(notes))
  if (parts.length === 0) return null
  const label = [
    preset.instructions ? `style: ${preset.name}` : '',
    genres.length ? `genre: ${genres.map((g) => g.name).join(' + ')}` : ''
  ]
    .filter(Boolean)
    .join('; ')
  return `How to narrate${label ? ` (${label})` : ''}:\n${parts.join('\n\n')}`
}
