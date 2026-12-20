// Migration 12: meaning-search fingerprints (embeddings) for saved memories.
//
// Each memory's text is turned into a vector once and kept here, so the narrator
// does not have to work it out again on every reply. This table is only a cache:
//
//  * It holds nothing you wrote and no history. Deleting a row only means that
//    memory's fingerprint is worked out again next time it is needed.
//  * record_key is "<kind>:<id>", e.g. "character:4f1c…".
//  * model says which model made the vector. Vectors from different models can't
//    be compared, so switching model simply makes new rows.
//  * text_hash is a fingerprint of the memory's text. If you edit the memory, the
//    hash no longer matches and the vector is made again.
//  * Like everything else about a world, it lives in that universe's own database.

export const memoryVectorsMigration = {
  version: 12,
  name: 'memory vectors',
  sql: /* sql */ `
    CREATE TABLE memory_vectors (
      record_key  TEXT NOT NULL,
      model       TEXT NOT NULL,
      text_hash   TEXT NOT NULL,
      dims        INTEGER NOT NULL,
      vector      BLOB NOT NULL,
      updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      PRIMARY KEY (record_key, model)
    );
  `
}
