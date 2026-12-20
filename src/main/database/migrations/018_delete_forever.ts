// Migration 18: "Delete forever" for memories in the World memory Removed tab.
//
// Until now removed memories could only be restored, never cleared out. Events and
// world-state entries were protected by triggers that refused every DELETE. They are
// still protected, but now in the same way as messages and chats (migration 3): a
// delete is allowed ONLY while the app has switched on meta.allow_delete inside the
// transaction of a Delete forever you confirmed. Any other DELETE is still refused.
//
// record_history is untouched: it stays permanent, so a before/after copy of every
// change to a deleted memory is still kept inside the database.

const ALLOWED = `COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'`

export const deleteForeverMigration = {
  version: 18,
  name: 'delete forever',
  sql: /* sql */ `
    DROP TRIGGER events_no_delete;
    CREATE TRIGGER events_no_delete BEFORE DELETE ON events
    WHEN ${ALLOWED}
    BEGIN
      SELECT RAISE(ABORT, 'Events can only be deleted with Delete forever in the Removed tab.');
    END;

    DROP TRIGGER world_state_no_delete;
    CREATE TRIGGER world_state_no_delete BEFORE DELETE ON world_state
    WHEN ${ALLOWED}
    BEGIN
      SELECT RAISE(ABORT, 'World state can only be deleted with Delete forever in the Removed tab.');
    END;
  `
}
