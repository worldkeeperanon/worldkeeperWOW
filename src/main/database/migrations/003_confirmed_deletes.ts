// Migration 3: let the user delete chats and messages, but only on purpose.
//
// Migration 2 made messages impossible to delete. Users still need to get rid of
// bad replies and old chats, so deleting is now allowed, but ONLY while the app has
// switched on a flag in the meta table ('allow_delete' = '1'). The app sets that flag
// inside the same transaction as a delete you confirmed, and switches it off again
// straight away. Any other DELETE (for example from a bug) is still refused.
//
// Messages still cannot be rewritten: that trigger from migration 2 is unchanged.

export const confirmedDeletesMigration = {
  version: 3,
  name: 'confirmed deletes',
  sql: /* sql */ `
    DROP TRIGGER messages_no_delete;
    CREATE TRIGGER messages_no_delete BEFORE DELETE ON messages
    WHEN COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'
    BEGIN
      SELECT RAISE(ABORT, 'Messages can only be deleted through the app''s Delete button.');
    END;

    CREATE TRIGGER conversations_no_delete BEFORE DELETE ON conversations
    WHEN COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'
    BEGIN
      SELECT RAISE(ABORT, 'Chats can only be deleted through the app''s Delete button.');
    END;
  `
}
