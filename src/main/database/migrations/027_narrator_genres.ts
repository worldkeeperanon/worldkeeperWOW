// Migration 27: narrator genres.
//
// The Style tab used to be one list that mixed HOW the story is written (Visual
// novel, Literary...) with WHAT KIND of story it is (Slow-burn romance, Horror...),
// so you couldn't have a visual novel that is also a romance. Now they are two
// pickers: a writing style (preset_id, pick one) and genres (genre_ids, pick a few,
// stored as comma-separated ids like "romance,comedy").
//
// Universes that had picked a genre-type narrator keep it as their genre and get
// the Classic storyteller as their writing style. Your own notes are not touched.

export const narratorGenresMigration = {
  version: 27,
  name: 'narrator_genres',
  sql: /* sql */ `
    ALTER TABLE narrator_profile ADD COLUMN genre_ids TEXT NOT NULL DEFAULT '';
    UPDATE narrator_profile
       SET genre_ids = preset_id, preset_id = 'classic'
     WHERE preset_id IN ('dark', 'cozy', 'horror', 'comedy', 'anime', 'romance', 'mystery', 'epic', 'sci-fi', 'thriller');
  `
}
