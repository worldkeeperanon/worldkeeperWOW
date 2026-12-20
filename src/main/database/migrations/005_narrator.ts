// Migration 5: narrator chats (Milestone 4).
//
// Worldkeeper is built around a NARRATOR: the AI voices the world itself and every
// character in it, instead of playing a single character card.
//
//  * narrator_profile: the narrator of this universe. There is exactly one row
//    (id = 1). Every change is also copied to record_history, so earlier versions
//    of the premise and style are never lost.
//  * conversations.mode: 'narrator' for new chats. Chats made before this update
//    stay 'character' and keep working exactly as before.
//  * conversations.user_persona: a short description of who you play in that chat.

export const narratorMigration = {
  version: 5,
  name: 'narrator chats',
  sql: /* sql */ `
    CREATE TABLE narrator_profile (
      id              INTEGER PRIMARY KEY CHECK (id = 1),
      premise         TEXT NOT NULL DEFAULT '',
      style           TEXT NOT NULL DEFAULT '',
      default_opening TEXT NOT NULL DEFAULT '',
      use_memories    INTEGER NOT NULL DEFAULT 1 CHECK (use_memories IN (0, 1)),
      updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    INSERT INTO narrator_profile (id) VALUES (1);
    CREATE TRIGGER narrator_profile_no_delete BEFORE DELETE ON narrator_profile
    BEGIN
      SELECT RAISE(ABORT, 'The narrator cannot be deleted.');
    END;

    ALTER TABLE conversations ADD COLUMN mode TEXT NOT NULL DEFAULT 'character'
      CHECK (mode IN ('character', 'narrator'));
    ALTER TABLE conversations ADD COLUMN user_persona TEXT NOT NULL DEFAULT '';
  `
}
