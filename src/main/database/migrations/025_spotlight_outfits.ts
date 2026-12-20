// Migration 25: outfit sets and the character spotlight.
//
//  * images.outfit: which outfit a picture shows ("uniform", "pajamas", ...). Pictures
//    with the same outfit form a set (plain picture + expressions). '' = the usual look.
//  * conversations.spotlight: this chat's spotlight choices, as JSON (see
//    shared/spotlight.ts): characters you keep in the story, ones you'd rather
//    leave out, and anyone you asked to bring back in the next reply. '{}' = none.
//
// Only adds columns, so it can be renumbered if another migration lands first.

export const spotlightOutfitsMigration = {
  version: 25,
  name: 'spotlight_outfits',
  sql: /* sql */ `
    ALTER TABLE images ADD COLUMN outfit TEXT NOT NULL DEFAULT '';
    ALTER TABLE conversations ADD COLUMN spotlight TEXT NOT NULL DEFAULT '{}';
  `
}
