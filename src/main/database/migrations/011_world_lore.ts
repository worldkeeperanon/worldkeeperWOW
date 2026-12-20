// Migration 11: World & lore, and ready-made narrators.
//
//  * The single "World premise" box becomes five parts of a World & lore section
//    that the narrator reads in full on every reply. The old premise text stays in
//    the `premise` column, which is now the "Overview" part, so nothing moves.
//  * preset_id: which ready-made narrator style is used (see
//    src/shared/narratorPresets.ts). New universes start with 'classic'. Universes
//    that already had their own "How to narrate" text get 'custom', so they keep
//    sounding exactly as before; that text is now "Your own notes".

export const worldLoreMigration = {
  version: 11,
  name: 'world and lore, narrator presets',
  sql: /* sql */ `
    ALTER TABLE narrator_profile ADD COLUMN setting TEXT NOT NULL DEFAULT '';
    ALTER TABLE narrator_profile ADD COLUMN tone TEXT NOT NULL DEFAULT '';
    ALTER TABLE narrator_profile ADD COLUMN rules TEXT NOT NULL DEFAULT '';
    ALTER TABLE narrator_profile ADD COLUMN lore TEXT NOT NULL DEFAULT '';
    ALTER TABLE narrator_profile ADD COLUMN preset_id TEXT NOT NULL DEFAULT 'classic';
    UPDATE narrator_profile SET preset_id = 'custom' WHERE trim(style) <> '';
  `
}
