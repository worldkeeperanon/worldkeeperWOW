// Migration 15: bonds (the relationship tracker).
//
// A bond is how one character feels about YOU (the character you play) in ONE chat.
// Bonds belong to a chat, not to the whole universe: the same character can come to
// trust you in one story and hate you in another.
//
// Each bond has three scores from -10 to +10 (trust, affection, respect) and a short
// "feeling" line, e.g. "protective but wary".
//
// Like world_state, a bond is never overwritten. Every change ADDS a new row with the
// new scores, how much each one moved, and why; the old row points at the new one
// through superseded_by_id. So the whole history of how a feeling grew is kept. The
// newest row (superseded_by_id IS NULL) is the current bond.
//
// Rows can only be deleted while the app's delete flag is on (see migration 3), which
// happens only when you delete the chat itself forever.

export const bondsMigration = {
  version: 15,
  name: 'bonds',
  sql: /* sql */ `
    CREATE TABLE bonds (
      id                TEXT PRIMARY KEY,
      conversation_id   TEXT NOT NULL REFERENCES conversations(id),
      character_id      TEXT NOT NULL REFERENCES characters(id),
      trust             INTEGER NOT NULL DEFAULT 0 CHECK (trust BETWEEN -10 AND 10),
      affection         INTEGER NOT NULL DEFAULT 0 CHECK (affection BETWEEN -10 AND 10),
      respect           INTEGER NOT NULL DEFAULT 0 CHECK (respect BETWEEN -10 AND 10),
      feeling           TEXT NOT NULL DEFAULT '',
      -- How this step changed the scores, and why (shown in the bond's history).
      trust_change      INTEGER NOT NULL DEFAULT 0,
      affection_change  INTEGER NOT NULL DEFAULT 0,
      respect_change    INTEGER NOT NULL DEFAULT 0,
      why               TEXT NOT NULL DEFAULT '',
      changed_by        TEXT NOT NULL DEFAULT 'ai-approved' CHECK (changed_by IN ('ai-approved', 'user')),
      superseded_by_id  TEXT REFERENCES bonds(id),
      created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    -- Only one current bond per character per chat.
    CREATE UNIQUE INDEX idx_bonds_current ON bonds(conversation_id, character_id) WHERE superseded_by_id IS NULL;
    CREATE INDEX idx_bonds_conversation ON bonds(conversation_id, created_at);

    CREATE TRIGGER bonds_no_rewrite BEFORE UPDATE ON bonds
    WHEN OLD.trust IS NOT NEW.trust OR OLD.affection IS NOT NEW.affection OR OLD.respect IS NOT NEW.respect
      OR OLD.feeling IS NOT NEW.feeling OR OLD.why IS NOT NEW.why
      OR OLD.trust_change IS NOT NEW.trust_change OR OLD.affection_change IS NOT NEW.affection_change
      OR OLD.respect_change IS NOT NEW.respect_change
      OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.character_id IS NOT NEW.character_id
      OR OLD.created_at IS NOT NEW.created_at OR OLD.id IS NOT NEW.id
    BEGIN
      SELECT RAISE(ABORT, 'Bond history cannot be rewritten. Add a new change instead.');
    END;
    CREATE TRIGGER bonds_no_delete BEFORE DELETE ON bonds
    WHEN COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'
    BEGIN
      SELECT RAISE(ABORT, 'Bonds are deleted only together with their chat.');
    END;
  `
}
