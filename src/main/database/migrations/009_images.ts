// Migration 9: pictures (portraits and galleries; expressions later).
//
// The picture FILES live in this universe's own folder, Universes\<id>\images\,
// named by the picture's id. This table says what each file is:
//
//  * character_id: whose picture it is. Today these are your persona copies, but
//    any character can have pictures, so world characters can get portraits later.
//  * kind: 'gallery' now. 'expression' is reserved for the planned expression
//    system, where label says which one ("angry", "smiling").
//  * source_library_image_id: the library picture it was copied from, so "Copy new
//    pictures from library" knows which ones this universe already has.
//  * deleted_at: set when the picture is moved to Recently deleted. Only "delete
//    forever" removes the row and the file.
//
// characters.portrait_image_id points at the picture used as that character's portrait.

export const imagesMigration = {
  version: 9,
  name: 'images',
  sql: /* sql */ `
    CREATE TABLE images (
      id                      TEXT PRIMARY KEY,
      character_id            TEXT NOT NULL REFERENCES characters(id),
      kind                    TEXT NOT NULL DEFAULT 'gallery' CHECK (kind IN ('gallery', 'expression')),
      label                   TEXT NOT NULL DEFAULT '',
      file                    TEXT NOT NULL,
      file_name               TEXT NOT NULL DEFAULT '',
      bytes                   INTEGER NOT NULL DEFAULT 0,
      source_library_image_id TEXT,
      created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      deleted_at              TEXT
    );
    CREATE INDEX idx_images_character ON images(character_id, kind);

    ALTER TABLE characters ADD COLUMN portrait_image_id TEXT REFERENCES images(id);
  `
}
