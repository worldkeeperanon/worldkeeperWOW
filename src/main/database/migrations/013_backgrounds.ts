// Migration 13: scene backgrounds for places.
//
// A background is a wide picture of a place (no people in it), shown behind the
// characters in visual novel mode. Like portraits, the FILES live in this universe's
// own folder, Universes\<id>\images\, named by the picture's id. This table says what
// each file is:
//
//  * location_id: the place it shows. Every background belongs to one location.
//  * label: an optional note, e.g. "night" or "in the rain".
//  * deleted_at: set when it is moved to Deleted. Only "delete forever" removes the
//    row and the file.
//
// locations.background_id is the background shown when the story is at that place.
// conversations.background_pin lets one chat keep a background of your choice:
// NULL = pick automatically, 'none' = no background, otherwise a background id.

export const backgroundsMigration = {
  version: 13,
  name: 'backgrounds',
  sql: /* sql */ `
    CREATE TABLE backgrounds (
      id          TEXT PRIMARY KEY,
      location_id TEXT NOT NULL REFERENCES locations(id),
      label       TEXT NOT NULL DEFAULT '',
      file        TEXT NOT NULL,
      file_name   TEXT NOT NULL DEFAULT '',
      bytes       INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      deleted_at  TEXT
    );
    CREATE INDEX idx_backgrounds_location ON backgrounds(location_id);

    ALTER TABLE locations ADD COLUMN background_id TEXT REFERENCES backgrounds(id);
    ALTER TABLE conversations ADD COLUMN background_pin TEXT;
  `
}
