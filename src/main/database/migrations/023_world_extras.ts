// Migration 23: the world map, the world calendar and the rumour board.
//
// MAPS
//  * maps: map pictures of this universe. The FILES live in Universes\<id>\images\
//    like portraits and backgrounds. location_id says which place a map shows (the
//    Tokyo map shows Tokyo), so clicking that place's pin on a bigger map opens it.
//  * map_pins: where a place sits on a map, as fractions of the picture's width and
//    height (0..1), so pins stay put whatever size the map is shown at.
//
// CALENDAR
//  * calendar: one row with how days are named in this universe (see shared/calendar.ts),
//    stored as JSON because it is settings, not story.
//  * chat_clock: the date and time of day in each chat. Like bonds, a step is never
//    changed: moving time ADDS a row, so the newest row is "now" and older rows are
//    the history. message_at is when the chat's newest message was written when the
//    step happened; it is how saved events are dated ("what happened on which day").
//
// RUMOURS
//  * rumours: gossip and news people in the world are passing around, mostly about
//    what you did. Each belongs to the chat it came from (NULL = told everywhere, for
//    ones you add yourself). truth is for the narrator: true, exaggerated, false or
//    unknown. Faded rumours stay on the board's Faded list.
//
// Chat clocks and a chat's rumours are deleted only together with their chat.

export const worldExtrasMigration = {
  version: 23,
  name: 'world_extras',
  sql: /* sql */ `
    CREATE TABLE maps (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      location_id  TEXT REFERENCES locations(id),
      file         TEXT NOT NULL,
      file_name    TEXT NOT NULL DEFAULT '',
      bytes        INTEGER NOT NULL DEFAULT 0,
      width        INTEGER NOT NULL DEFAULT 0,
      height       INTEGER NOT NULL DEFAULT 0,
      sort_order   REAL NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE map_pins (
      id          TEXT PRIMARY KEY,
      map_id      TEXT NOT NULL REFERENCES maps(id),
      location_id TEXT NOT NULL REFERENCES locations(id),
      x           REAL NOT NULL CHECK (x BETWEEN 0 AND 1),
      y           REAL NOT NULL CHECK (y BETWEEN 0 AND 1),
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      UNIQUE (map_id, location_id)
    );

    CREATE TABLE calendar (
      id         INTEGER PRIMARY KEY CHECK (id = 1),
      config     TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE chat_clock (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      day             INTEGER NOT NULL,
      time_of_day     TEXT NOT NULL,
      days_passed     INTEGER NOT NULL DEFAULT 0,
      why             TEXT NOT NULL DEFAULT '',
      changed_by      TEXT NOT NULL CHECK (changed_by IN ('ai-approved', 'user', 'system')),
      message_id      TEXT,
      message_at      TEXT,
      created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX idx_chat_clock_conversation ON chat_clock(conversation_id, created_at);
    CREATE TRIGGER chat_clock_no_rewrite BEFORE UPDATE ON chat_clock
    BEGIN
      SELECT RAISE(ABORT, 'The clock history cannot be rewritten. Move time instead.');
    END;
    CREATE TRIGGER chat_clock_no_delete BEFORE DELETE ON chat_clock
    WHEN COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'
    BEGIN
      SELECT RAISE(ABORT, 'A chat clock is deleted only together with its chat.');
    END;

    CREATE TABLE rumours (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT REFERENCES conversations(id),
      kind            TEXT NOT NULL DEFAULT 'rumour' CHECK (kind IN ('rumour', 'news')),
      headline        TEXT NOT NULL,
      details         TEXT NOT NULL DEFAULT '',
      heard_at        TEXT NOT NULL DEFAULT '',
      truth           TEXT NOT NULL DEFAULT 'unknown' CHECK (truth IN ('true', 'exaggerated', 'false', 'unknown')),
      status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'faded')),
      story_day       INTEGER,
      created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX idx_rumours_conversation ON rumours(conversation_id, status);
    CREATE TRIGGER rumours_no_delete BEFORE DELETE ON rumours
    WHEN COALESCE((SELECT value FROM meta WHERE key = 'allow_delete'), '0') <> '1'
    BEGIN
      SELECT RAISE(ABORT, 'Rumours are deleted only with Delete forever or together with their chat.');
    END;
  `
}
