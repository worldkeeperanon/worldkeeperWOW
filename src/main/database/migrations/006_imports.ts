// Migration 6: importing character cards and lorebooks (Milestone 4).
//
// When you import a file, its contents are kept in `imports`, exactly as read.
// Each suggestion made from it points back here (as its source), so an approved
// memory can always show which file it came from, the same way chat memories
// show the message they came from.

export const importsMigration = {
  version: 6,
  name: 'imports',
  sql: /* sql */ `
    CREATE TABLE imports (
      id         TEXT PRIMARY KEY,
      file_name  TEXT NOT NULL,
      format     TEXT NOT NULL,           -- 'character card' or 'lorebook'
      raw_json   TEXT NOT NULL,           -- the card or lorebook as read from the file
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TRIGGER imports_no_change BEFORE UPDATE ON imports
    BEGIN
      SELECT RAISE(ABORT, 'Imported files are kept as they were read.');
    END;
    CREATE TRIGGER imports_no_delete BEFORE DELETE ON imports
    BEGIN
      SELECT RAISE(ABORT, 'Imported files are kept as sources for your memories.');
    END;
  `
}
