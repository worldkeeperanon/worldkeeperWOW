// Migration 21: how long the narrator's replies should be in each chat
// ('short', 'normal' or 'long'), switched with one click beside the message box.

export const replyLengthMigration = {
  version: 21,
  name: 'reply_length',
  sql: /* sql */ `
    ALTER TABLE conversations ADD COLUMN reply_length TEXT NOT NULL DEFAULT 'normal'
      CHECK (reply_length IN ('short', 'normal', 'long'));
  `
}
