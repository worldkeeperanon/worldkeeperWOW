// Migration 17: story checkpoints and routes.
//
// Deleting or rerolling replies only rewinds the CHAT. Everything the world learned
// in that stretch (approved memories, timeline events, story threads, bonds) would
// stay. A checkpoint fixes that: it is a saved copy of the world at one moment of a
// chat, so you can go back to it later, chat AND world together.
//
//  * checkpoints: one saved moment. `snapshot` is a gzip-packed JSON copy of every
//    memory table (characters, places, groups, lore, story threads, events,
//    relationships, knowledge, world facts) and this chat's bonds, taken when it was
//    saved. `message_id` is the message the chat was showing; `message_path` is the
//    whole visible branch, so if that message is deleted later the chat can still go
//    back to the nearest message before it. A checkpoint never changes: only
//    hidden_at may be set (Remove) or cleared (Restore).
//  * story_routes: "what if" paths through one chat. Each route keeps its own world:
//    when you leave a route, where you were is saved as a checkpoint on it, and
//    coming back restores that checkpoint.
//  * conversations.route_id: the route the chat is on now.
//  * bonds.archived_at: a rewind to before a bond existed hides that bond (it is
//    never deleted, and its history stays).
//
// Going back never erases anything: memories made later are moved to Removed,
// changed ones get their old wording back (with record_history), world facts and
// bonds get a NEW row with the old values, and an automatic "Before rewinding"
// checkpoint is always saved first, so every rewind can be undone.

const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

export const checkpointsMigration = {
  version: 17,
  name: 'checkpoints',
  sql: /* sql */ `
    CREATE TABLE story_routes (
      id                         TEXT PRIMARY KEY,
      conversation_id            TEXT NOT NULL REFERENCES conversations(id),
      name                       TEXT NOT NULL,
      started_from_checkpoint_id TEXT,          -- plain text: the checkpoint it branched from
      created_at                 TEXT NOT NULL DEFAULT ${NOW},
      archived_at                TEXT
    );
    CREATE INDEX idx_story_routes_conversation ON story_routes(conversation_id, created_at);

    CREATE TABLE checkpoints (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      route_id        TEXT REFERENCES story_routes(id),
      message_id      TEXT,                     -- plain text: messages can be deleted
      message_path    TEXT NOT NULL DEFAULT '[]',
      label           TEXT NOT NULL,
      kind            TEXT NOT NULL CHECK (kind IN ('manual', 'start', 'before-rewind', 'route-tip')),
      snapshot        BLOB NOT NULL,
      counts          TEXT NOT NULL DEFAULT '{}',
      created_at      TEXT NOT NULL DEFAULT ${NOW},
      hidden_at       TEXT
    );
    CREATE INDEX idx_checkpoints_conversation ON checkpoints(conversation_id, created_at);

    CREATE TRIGGER checkpoints_no_rewrite BEFORE UPDATE ON checkpoints
    WHEN OLD.snapshot IS NOT NEW.snapshot OR OLD.message_id IS NOT NEW.message_id
      OR OLD.message_path IS NOT NEW.message_path OR OLD.label IS NOT NEW.label
      OR OLD.kind IS NOT NEW.kind OR OLD.route_id IS NOT NEW.route_id
      OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.counts IS NOT NEW.counts
      OR OLD.created_at IS NOT NEW.created_at OR OLD.id IS NOT NEW.id
    BEGIN
      SELECT RAISE(ABORT, 'A checkpoint never changes. Save a new one instead.');
    END;
    CREATE TRIGGER checkpoints_no_delete BEFORE DELETE ON checkpoints
    WHEN COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'
    BEGIN
      SELECT RAISE(ABORT, 'Checkpoints are deleted only together with their chat.');
    END;
    CREATE TRIGGER story_routes_no_delete BEFORE DELETE ON story_routes
    WHEN COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'
    BEGIN
      SELECT RAISE(ABORT, 'Routes are deleted only together with their chat.');
    END;

    ALTER TABLE conversations ADD COLUMN route_id TEXT;
    ALTER TABLE bonds ADD COLUMN archived_at TEXT;
  `
}
