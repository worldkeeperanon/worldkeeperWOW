// Migration 10: "Story so far" summaries for automatic context rollover.
//
// When a chat gets too long for the model, older messages are summed up and the
// prompt is rebuilt from: instructions, memories, this summary, and the newest
// messages. The chat itself is NOT changed: every message stays where it is.
//
//  * cut_message_id: the last message the summary covers. Messages after it are sent
//    to the AI in full. It is deliberately not a foreign key: if you delete that
//    message later, the summary is kept (history is never silently thrown away), it
//    just no longer matches any branch and stops being used.
//  * A summary only applies to a branch that CONTAINS its cut message, so if you go
//    back and reroll or edit an older message, that branch never gets a summary of
//    events it does not have.
//  * Rows are never changed. Editing a summary saves a new row (kind 'edit') that
//    points back at the one it replaced (previous_id).
//  * source_message_ids: the messages newly summed up in this version, as JSON.

export const contextSummariesMigration = {
  version: 10,
  name: 'context summaries',
  sql: /* sql */ `
    CREATE TABLE context_summaries (
      id                 TEXT PRIMARY KEY,
      conversation_id    TEXT NOT NULL REFERENCES conversations(id),
      cut_message_id     TEXT NOT NULL,
      previous_id        TEXT,
      kind               TEXT NOT NULL CHECK (kind IN ('automatic', 'manual', 'edit')),
      summary            TEXT NOT NULL,
      source_message_ids TEXT NOT NULL DEFAULT '[]',
      covered_messages   INTEGER NOT NULL DEFAULT 0,
      model              TEXT,
      raw_response       TEXT,
      pending_proposals  INTEGER NOT NULL DEFAULT 0,
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX idx_context_summaries_conversation ON context_summaries(conversation_id, created_at);

    CREATE TRIGGER context_summaries_no_update BEFORE UPDATE ON context_summaries
    BEGIN
      SELECT RAISE(ABORT, 'Summaries are never changed; an edit is saved as a new version.');
    END;

    CREATE TRIGGER context_summaries_no_delete BEFORE DELETE ON context_summaries
    WHEN COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'
    BEGIN
      SELECT RAISE(ABORT, 'Summaries are only removed when their chat is deleted forever.');
    END;
  `
}
