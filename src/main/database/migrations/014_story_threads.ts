// Migration 14: story threads.
//
// A story thread is a loose end the story should come back to: a mystery, a promise,
// a goal, a threat, a secret or a rumour. Open threads are given to the narrator on
// every reply so it can weave them back in, and resolved ones say how they ended.
//
// Like every memory, a thread only joins the world when you approve it (or add it
// yourself). Resolving or reopening one changes it in place; the old copy is kept in
// record_history, so its whole story can be seen and brought back.
//
//  * thread_type:  mystery, promise, goal, threat, secret, rumour (free text)
//  * involves:     JSON list of names it is about (characters, places, groups)
//  * status:       'open' or 'resolved'
//  * resolution:   how it was resolved (empty while open)
//  * archived_at:  set when it is removed on the World memory page (can be restored)

export const storyThreadsMigration = {
  version: 14,
  name: 'story threads',
  sql: /* sql */ `
    CREATE TABLE story_threads (
      id              TEXT PRIMARY KEY,
      title           TEXT NOT NULL,
      thread_type     TEXT NOT NULL DEFAULT '',
      description     TEXT NOT NULL DEFAULT '',
      involves        TEXT NOT NULL DEFAULT '[]',
      status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      resolution      TEXT NOT NULL DEFAULT '',
      conversation_id TEXT,                 -- the chat it started in, if any (no foreign key: chats can be deleted)
      details         TEXT NOT NULL DEFAULT '{}',
      created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      resolved_at     TEXT,
      archived_at     TEXT
    );
    CREATE INDEX idx_story_threads_status ON story_threads(status, updated_at);
  `
}
