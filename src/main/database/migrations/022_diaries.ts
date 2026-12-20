// Migration 22: character diaries.
//
// A diary entry is a character's private journal page about the story so far, in
// one chat. The AI writes it when you ask; it is never part of the story and the
// narrator never reads it. It goes away by itself when the chat is deleted forever,
// or when the character is deleted forever (ON DELETE CASCADE).
//
// up_to_message_id is plain text (no link), because messages can be deleted: it
// only says how far the story was when the entry was written.
//
// ("Meanwhile..." interludes need no new table: they are normal narrator messages
// marked in generation_meta.)

export const diariesMigration = {
  version: 22,
  name: 'diaries',
  sql: /* sql */ `
    CREATE TABLE diary_entries (
      id               TEXT PRIMARY KEY,
      conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      character_id     TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
      up_to_message_id TEXT,
      content          TEXT NOT NULL,
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX idx_diary_entries_chat ON diary_entries(conversation_id, character_id, created_at);
  `
}
