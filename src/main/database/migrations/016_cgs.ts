// Migration 16: CGs, the big story pictures of visual novel mode.
//
// A CG is a picture of one moment in a story ("Mira pulls you out of the river"),
// made with NovelAI from a chat and kept in the universe's CG gallery, so you can
// look back at your memories. Like portraits and backgrounds, the FILES live in this
// universe's own folder, Universes\<id>\images\, named by the picture's id.
//
//  * description: what happened, in plain words (shown in the gallery).
//  * prompt: the NovelAI tags it was made from, kept so it can be made again.
//  * conversation_id / message_id: the chat it was made in and the message that was
//    on screen. Plain text, not links: a CG is a memory and outlives its chat, so
//    deleting the chat forever only clears these.
//  * deleted_at: set when it is moved to Recently deleted. Only "delete forever"
//    removes the row and the file.
//
// conversations.shown_cg_id is the CG a chat is showing right now (until you press
// Dismiss CG), so it is still there when you come back to the chat.

export const cgsMigration = {
  version: 16,
  name: 'cgs',
  sql: /* sql */ `
    CREATE TABLE cgs (
      id              TEXT PRIMARY KEY,
      description     TEXT NOT NULL DEFAULT '',
      prompt          TEXT NOT NULL DEFAULT '',
      conversation_id TEXT,
      message_id      TEXT,
      file            TEXT NOT NULL,
      bytes           INTEGER NOT NULL DEFAULT 0,
      width           INTEGER NOT NULL DEFAULT 0,
      height          INTEGER NOT NULL DEFAULT 0,
      seed            INTEGER,
      created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      deleted_at      TEXT
    );
    CREATE INDEX idx_cgs_created ON cgs(created_at);

    ALTER TABLE conversations ADD COLUMN shown_cg_id TEXT;
  `
}
