// Migration 26: one lorebook source per memory.
//
// Re-importing a lorebook ("update from lorebook", or importing a renamed copy) used
// to add another "imported from ..." note to every character it touched, so a
// character imported three times showed three nearly identical notes. From now on
// approving an import keeps only the newest file's note (see MemoryRepository.approve).
//
// This tidies worlds that already have the extra notes: when a memory has notes from
// several imported files, only the notes from the newest of those files stay. Notes
// from chat messages and from you are never touched, and the imported files
// themselves (the imports table) are kept as they were read.

export const oneLorebookSourceMigration = {
  version: 26,
  name: 'one_lorebook_source',
  sql: /* sql */ `
    DELETE FROM source_refs
     WHERE source_type = 'import'
       AND EXISTS (
         SELECT 1
           FROM source_refs newer
           JOIN imports ni ON ni.id = newer.source_id
           JOIN imports oi ON oi.id = source_refs.source_id
          WHERE newer.source_type = 'import'
            AND newer.record_table = source_refs.record_table
            AND newer.record_id = source_refs.record_id
            AND ni.rowid > oi.rowid
       );
  `
}
