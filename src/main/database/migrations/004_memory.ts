// Migration 4: the memory system (Milestone 3).
//
// The AI reads chats and SUGGESTS facts. Suggestions wait in memory_proposals
// (created in migration 1) until you approve, edit or reject them. This step adds:
//
//  * memory_scans: a log of every time the AI read a chat, so the next scan only
//    reads new messages, and so a confusing AI answer can be looked at later.
//  * Extra columns on memory_proposals:
//      - kind:           character, location, event, ... (which table it is for)
//      - sources:        JSON list of the messages it came from, with the quoted words
//      - edited_payload: your edited version, if you changed it before approving.
//                        The AI's original stays untouched in `payload`.
//      - scan_id:        which scan produced it
//  * Triggers that protect the review record: a suggestion's original text can never
//    be changed, and once approved or rejected that decision is final.

export const memoryMigration = {
  version: 4,
  name: 'memory system',
  sql: /* sql */ `
    CREATE TABLE memory_scans (
      id               TEXT PRIMARY KEY,
      conversation_id  TEXT NOT NULL,          -- no foreign key: the log may outlive a deleted chat
      first_message_id TEXT,                   -- first new message the AI read
      last_message_id  TEXT,                   -- last message the AI read; the next scan starts after it
      message_count    INTEGER NOT NULL DEFAULT 0,
      status           TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed', 'cancelled')),
      automatic        INTEGER NOT NULL DEFAULT 0,
      model            TEXT,
      proposal_count   INTEGER NOT NULL DEFAULT 0,
      dropped_count    INTEGER NOT NULL DEFAULT 0,
      raw_response     TEXT,                   -- what the AI answered, for troubleshooting
      error            TEXT,
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      finished_at      TEXT
    );
    CREATE INDEX idx_scans_conversation ON memory_scans(conversation_id, created_at);

    ALTER TABLE memory_proposals ADD COLUMN kind TEXT;
    ALTER TABLE memory_proposals ADD COLUMN sources TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE memory_proposals ADD COLUMN edited_payload TEXT;
    ALTER TABLE memory_proposals ADD COLUMN scan_id TEXT REFERENCES memory_scans(id);

    CREATE TRIGGER memory_proposals_keep_original BEFORE UPDATE ON memory_proposals
    WHEN OLD.payload IS NOT NEW.payload OR OLD.kind IS NOT NEW.kind
      OR OLD.created_at IS NOT NEW.created_at OR OLD.id IS NOT NEW.id
    BEGIN
      SELECT RAISE(ABORT, 'The AI''s original suggestion is kept as it was. Edits go in edited_payload.');
    END;
    CREATE TRIGGER memory_proposals_final_decision BEFORE UPDATE ON memory_proposals
    WHEN OLD.status <> 'pending' AND (NEW.status IS NOT OLD.status OR NEW.edited_payload IS NOT OLD.edited_payload)
    BEGIN
      SELECT RAISE(ABORT, 'This suggestion was already reviewed.');
    END;
  `
}
