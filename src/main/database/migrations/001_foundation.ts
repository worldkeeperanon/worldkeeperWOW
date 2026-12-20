// Migration 1: the foundation tables for a universe.
//
// Nothing here is the "memory engine" yet. These tables are the empty shelves
// that later milestones will fill. A few design rules are built in from day one:
//
//  * Every row has a random text id (a UUID), so records can be referenced safely
//    from other tables, from source references and from memory proposals.
//  * Things are "archived" (archived_at is set) instead of deleted, so history survives.
//  * Events and world-state entries are append-only: SQLite triggers refuse to
//    delete them or rewrite what they say. A correction is a new row that points
//    at the row it supersedes.
//  * source_refs records where any piece of memory came from (a message, a lore entry, the user...).
//  * memory_proposals is where AI-suggested changes wait for the user's approval.
//  * record_history keeps a before/after copy of every approved change.

const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

export const foundationMigration = {
  version: 1,
  name: 'foundation tables',
  sql: /* sql */ `
    -- Facts about the database itself (which universe it belongs to, etc.)
    CREATE TABLE meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    ------------------------------------------------------------------
    -- World entities
    ------------------------------------------------------------------
    CREATE TABLE characters (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      aliases     TEXT NOT NULL DEFAULT '[]',   -- JSON array of other names
      summary     TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'active',
      details     TEXT NOT NULL DEFAULT '{}',   -- JSON for flexible extra fields
      created_at  TEXT NOT NULL DEFAULT ${NOW},
      updated_at  TEXT NOT NULL DEFAULT ${NOW},
      archived_at TEXT
    );

    CREATE TABLE locations (
      id                 TEXT PRIMARY KEY,
      name               TEXT NOT NULL,
      location_type      TEXT NOT NULL DEFAULT '',
      parent_location_id TEXT REFERENCES locations(id),
      summary            TEXT NOT NULL DEFAULT '',
      details            TEXT NOT NULL DEFAULT '{}',
      created_at         TEXT NOT NULL DEFAULT ${NOW},
      updated_at         TEXT NOT NULL DEFAULT ${NOW},
      archived_at        TEXT
    );

    CREATE TABLE factions (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      faction_type TEXT NOT NULL DEFAULT '',
      summary      TEXT NOT NULL DEFAULT '',
      details      TEXT NOT NULL DEFAULT '{}',
      created_at   TEXT NOT NULL DEFAULT ${NOW},
      updated_at   TEXT NOT NULL DEFAULT ${NOW},
      archived_at  TEXT
    );

    CREATE TABLE lore_entries (
      id          TEXT PRIMARY KEY,
      title       TEXT NOT NULL,
      category    TEXT NOT NULL DEFAULT '',
      content     TEXT NOT NULL DEFAULT '',
      keywords    TEXT NOT NULL DEFAULT '[]',   -- JSON array, for future retrieval
      created_at  TEXT NOT NULL DEFAULT ${NOW},
      updated_at  TEXT NOT NULL DEFAULT ${NOW},
      archived_at TEXT
    );

    ------------------------------------------------------------------
    -- Conversations (the roleplay itself)
    ------------------------------------------------------------------
    CREATE TABLE conversations (
      id          TEXT PRIMARY KEY,
      title       TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL DEFAULT ${NOW},
      updated_at  TEXT NOT NULL DEFAULT ${NOW},
      archived_at TEXT
    );

    CREATE TABLE messages (
      id                   TEXT PRIMARY KEY,
      conversation_id      TEXT NOT NULL REFERENCES conversations(id),
      parent_message_id    TEXT REFERENCES messages(id),  -- allows branches / rerolls later
      role                 TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'narrator')),
      speaker_character_id TEXT REFERENCES characters(id),
      content              TEXT NOT NULL,
      generation_meta      TEXT NOT NULL DEFAULT '{}',    -- JSON: model, settings used, etc.
      created_at           TEXT NOT NULL DEFAULT ${NOW},
      edited_at            TEXT,
      archived_at          TEXT
    );
    CREATE INDEX idx_messages_conversation ON messages(conversation_id, created_at);

    ------------------------------------------------------------------
    -- History and state
    ------------------------------------------------------------------
    CREATE TABLE events (
      id                     TEXT PRIMARY KEY,
      title                  TEXT NOT NULL,
      description            TEXT NOT NULL DEFAULT '',
      in_world_time          TEXT NOT NULL DEFAULT '',  -- free text, e.g. "Third Age, spring"
      sort_order             REAL,                      -- story chronology, for ordering
      location_id            TEXT REFERENCES locations(id),
      conversation_id        TEXT REFERENCES conversations(id),
      status                 TEXT NOT NULL DEFAULT 'canon' CHECK (status IN ('canon', 'superseded')),
      superseded_by_event_id TEXT REFERENCES events(id),
      created_at             TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX idx_events_order ON events(sort_order);

    -- Who/what took part in an event.
    CREATE TABLE event_participants (
      event_id    TEXT NOT NULL REFERENCES events(id),
      entity_type TEXT NOT NULL CHECK (entity_type IN ('character', 'faction', 'location')),
      entity_id   TEXT NOT NULL,
      role        TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (event_id, entity_type, entity_id)
    );

    -- Events are permanent history: they cannot be deleted or rewritten.
    -- Only status and superseded_by_event_id may change (to mark a correction).
    CREATE TRIGGER events_no_delete BEFORE DELETE ON events
    BEGIN
      SELECT RAISE(ABORT, 'Events are permanent history and cannot be deleted. Supersede them instead.');
    END;
    CREATE TRIGGER events_no_rewrite BEFORE UPDATE ON events
    WHEN OLD.title IS NOT NEW.title
      OR OLD.description IS NOT NEW.description
      OR OLD.in_world_time IS NOT NEW.in_world_time
      OR OLD.created_at IS NOT NEW.created_at
      OR OLD.id IS NOT NEW.id
    BEGIN
      SELECT RAISE(ABORT, 'Events cannot be rewritten. Create a new event that supersedes this one.');
    END;

    CREATE TABLE relationships (
      id                   TEXT PRIMARY KEY,
      source_type          TEXT NOT NULL CHECK (source_type IN ('character', 'faction')),
      source_id            TEXT NOT NULL,
      target_type          TEXT NOT NULL CHECK (target_type IN ('character', 'faction')),
      target_id            TEXT NOT NULL,
      relationship_type    TEXT NOT NULL,              -- e.g. "sibling", "rival", "member of"
      description          TEXT NOT NULL DEFAULT '',
      started_by_event_id  TEXT REFERENCES events(id),
      ended_by_event_id    TEXT REFERENCES events(id),
      created_at           TEXT NOT NULL DEFAULT ${NOW},
      updated_at           TEXT NOT NULL DEFAULT ${NOW},
      archived_at          TEXT
    );
    CREATE INDEX idx_relationships_source ON relationships(source_type, source_id);
    CREATE INDEX idx_relationships_target ON relationships(target_type, target_id);

    -- The current state of the world as versioned facts.
    -- A change adds a new row and points the old row's superseded_by_id at it,
    -- so the full history of every fact is kept.
    CREATE TABLE world_state (
      id                  TEXT PRIMARY KEY,
      subject_type        TEXT NOT NULL CHECK (subject_type IN ('world', 'character', 'location', 'faction')),
      subject_id          TEXT,                   -- NULL when subject_type is 'world'
      key                 TEXT NOT NULL,          -- e.g. "season", "ruler", "health"
      value               TEXT NOT NULL,          -- JSON value
      valid_from_event_id TEXT REFERENCES events(id),
      superseded_by_id    TEXT REFERENCES world_state(id),
      created_at          TEXT NOT NULL DEFAULT ${NOW}
    );
    -- Only one *current* value per fact.
    CREATE UNIQUE INDEX idx_world_state_current
      ON world_state(subject_type, COALESCE(subject_id, ''), key)
      WHERE superseded_by_id IS NULL;
    CREATE TRIGGER world_state_no_delete BEFORE DELETE ON world_state
    BEGIN
      SELECT RAISE(ABORT, 'World state history cannot be deleted. Supersede the entry instead.');
    END;
    CREATE TRIGGER world_state_no_rewrite BEFORE UPDATE ON world_state
    WHEN OLD.value IS NOT NEW.value OR OLD.key IS NOT NEW.key
      OR OLD.subject_type IS NOT NEW.subject_type OR OLD.subject_id IS NOT NEW.subject_id
    BEGIN
      SELECT RAISE(ABORT, 'World state entries cannot be rewritten. Add a new entry that supersedes this one.');
    END;

    -- What each character knows or believes (which may differ from the truth).
    CREATE TABLE character_knowledge (
      id                    TEXT PRIMARY KEY,
      character_id          TEXT NOT NULL REFERENCES characters(id),
      subject_type          TEXT NOT NULL CHECK (subject_type IN ('event', 'character', 'location', 'faction', 'lore', 'fact')),
      subject_id            TEXT,
      belief                TEXT NOT NULL,          -- what the character thinks is true
      is_accurate           INTEGER CHECK (is_accurate IN (0, 1)),  -- NULL = unknown
      learned_at_event_id   TEXT REFERENCES events(id),
      learned_in_message_id TEXT REFERENCES messages(id),
      superseded_by_id      TEXT REFERENCES character_knowledge(id),
      created_at            TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX idx_knowledge_character ON character_knowledge(character_id);

    ------------------------------------------------------------------
    -- Memory safety: proposals, sources and history
    ------------------------------------------------------------------
    -- AI-suggested permanent changes wait here until the user approves or rejects them.
    CREATE TABLE memory_proposals (
      id                     TEXT PRIMARY KEY,
      status                 TEXT NOT NULL DEFAULT 'pending'
                               CHECK (status IN ('pending', 'approved', 'rejected', 'superseded')),
      change_type            TEXT NOT NULL CHECK (change_type IN ('create', 'update', 'archive')),
      target_table           TEXT NOT NULL,
      target_id              TEXT,                  -- NULL for 'create'
      payload                TEXT NOT NULL,         -- JSON of the proposed values
      reasoning              TEXT NOT NULL DEFAULT '',
      proposed_by            TEXT NOT NULL DEFAULT 'ai' CHECK (proposed_by IN ('ai', 'user', 'system')),
      model                  TEXT,
      source_conversation_id TEXT REFERENCES conversations(id),
      source_message_id      TEXT REFERENCES messages(id),
      created_at             TEXT NOT NULL DEFAULT ${NOW},
      reviewed_at            TEXT,
      review_note            TEXT
    );
    CREATE INDEX idx_proposals_status ON memory_proposals(status, created_at);

    -- Where a piece of memory came from. Any record can have several sources.
    CREATE TABLE source_refs (
      id           TEXT PRIMARY KEY,
      record_table TEXT NOT NULL,
      record_id    TEXT NOT NULL,
      source_type  TEXT NOT NULL CHECK (source_type IN ('message', 'conversation', 'lore_entry', 'event', 'user', 'import')),
      source_id    TEXT,
      excerpt      TEXT NOT NULL DEFAULT '',        -- the exact text that supports the memory
      created_at   TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX idx_source_refs_record ON source_refs(record_table, record_id);

    -- A before/after copy of every change made to memory records.
    CREATE TABLE record_history (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      record_table TEXT NOT NULL,
      record_id    TEXT NOT NULL,
      change_type  TEXT NOT NULL CHECK (change_type IN ('create', 'update', 'archive', 'restore')),
      before_json  TEXT,
      after_json   TEXT,
      proposal_id  TEXT REFERENCES memory_proposals(id),
      changed_by   TEXT NOT NULL CHECK (changed_by IN ('user', 'ai-approved', 'system')),
      changed_at   TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX idx_history_record ON record_history(record_table, record_id);
    CREATE TRIGGER record_history_no_delete BEFORE DELETE ON record_history
    BEGIN
      SELECT RAISE(ABORT, 'Record history is permanent.');
    END;
    CREATE TRIGGER record_history_no_update BEFORE UPDATE ON record_history
    BEGIN
      SELECT RAISE(ABORT, 'Record history is permanent.');
    END;
  `
}

/** Tables shown on the universe overview screen, in display order. */
export const FOUNDATION_TABLES = [
  'characters',
  'locations',
  'factions',
  'relationships',
  'events',
  'world_state',
  'character_knowledge',
  'conversations',
  'messages',
  'memory_proposals',
  'lore_entries'
] as const
