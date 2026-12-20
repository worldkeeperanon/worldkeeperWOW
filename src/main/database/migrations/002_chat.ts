// Migration 2: roleplay chat (Milestone 2).
//
// The foundation tables already had `conversations` and `messages`. This step adds
// what a real chat needs, without editing migration 1 (which has already shipped):
//
//  * Each conversation remembers which AI character it is with, what the user is
//    called in it, and which branch of the message tree is currently shown.
//  * Messages form a TREE. Every message points at the message before it
//    (parent_message_id). A reroll or an edit adds a new SIBLING with the same
//    parent instead of replacing the old message, so earlier versions survive.
//  * Triggers make a saved message's text permanent. The only thing that may
//    change on a message is archived_at (used to hide it) and edited_at.

export const chatMigration = {
  version: 2,
  name: 'roleplay chat',
  sql: /* sql */ `
    ALTER TABLE conversations ADD COLUMN character_id TEXT REFERENCES characters(id);
    ALTER TABLE conversations ADD COLUMN user_name TEXT NOT NULL DEFAULT 'You';
    -- The newest message of the branch on screen. Following parent links back
    -- from here gives the visible conversation.
    ALTER TABLE conversations ADD COLUMN active_leaf_id TEXT REFERENCES messages(id);

    -- When a message is an edited copy of another, this points at the original.
    ALTER TABLE messages ADD COLUMN revision_of_id TEXT REFERENCES messages(id);

    CREATE INDEX idx_messages_parent ON messages(conversation_id, parent_message_id);

    CREATE TRIGGER messages_no_delete BEFORE DELETE ON messages
    BEGIN
      SELECT RAISE(ABORT, 'Messages are permanent. Hide them instead.');
    END;
    CREATE TRIGGER messages_no_rewrite BEFORE UPDATE ON messages
    WHEN OLD.content IS NOT NEW.content
      OR OLD.role IS NOT NEW.role
      OR OLD.parent_message_id IS NOT NEW.parent_message_id
      OR OLD.conversation_id IS NOT NEW.conversation_id
      OR OLD.speaker_character_id IS NOT NEW.speaker_character_id
      OR OLD.created_at IS NOT NEW.created_at
      OR OLD.id IS NOT NEW.id
    BEGIN
      SELECT RAISE(ABORT, 'Saved messages cannot be rewritten. Edits are saved as a new version.');
    END;
  `
}
