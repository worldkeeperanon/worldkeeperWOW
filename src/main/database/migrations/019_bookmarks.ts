// Migration 19: bookmarks, the big moments of a chat you can jump back to.
//
// A bookmark points at one message. It goes away by itself when that message is
// deleted (ON DELETE CASCADE), or when the chat is deleted forever. The label is
// your own name for the moment ("The rooftop confession") and may be empty.
// One bookmark per message.

export const bookmarksMigration = {
  version: 19,
  name: 'bookmarks',
  sql: /* sql */ `
    CREATE TABLE bookmarks (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      message_id      TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      label           TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX idx_bookmarks_conversation ON bookmarks(conversation_id);
  `
}
