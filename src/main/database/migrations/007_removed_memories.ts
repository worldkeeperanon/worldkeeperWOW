// Migration 7: removing memories from the World memory page.
//
// "Remove" never erases anything: it sets archived_at, so the memory stops being
// shown and stops being given to the narrator, and it can be restored at any time.
// Every remove and restore is written to record_history.
//
// characters, locations, factions, relationships and lore_entries already had an
// archived_at column. This adds it to the three tables that did not. Their
// protective triggers only stop the text being rewritten, so archived_at may change.

export const removedMemoriesMigration = {
  version: 7,
  name: 'removed memories',
  sql: /* sql */ `
    ALTER TABLE events ADD COLUMN archived_at TEXT;
    ALTER TABLE world_state ADD COLUMN archived_at TEXT;
    ALTER TABLE character_knowledge ADD COLUMN archived_at TEXT;
  `
}
