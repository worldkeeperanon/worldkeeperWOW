// Migration 20: two small extras for each chat.
//
//  - director_note: your steering note for the narrator in this chat ("keep it a slow
//    burn", "it's night and raining"). Sent with every reply until you change it.
//  - recap: the newest "Previously on…" recap, saved as JSON with the message it was
//    written up to, so reopening the chat can show it again without asking the AI.
//    It is never part of the story or the prompt.

export const chatExtrasMigration = {
  version: 20,
  name: 'chat_extras',
  sql: /* sql */ `
    ALTER TABLE conversations ADD COLUMN director_note TEXT NOT NULL DEFAULT '';
    ALTER TABLE conversations ADD COLUMN recap TEXT NOT NULL DEFAULT '';
  `
}
