// Migration 24: chapters, so a long story reads like a book.
//
// A chapter break is the LAST message of a chapter: everything after it belongs to
// the next chapter, until the next break. So "End the chapter here" adds one row,
// and the newest chapter is simply the one that has not ended yet.
//
//  * title: your name for the chapter that ends here ("The rooftop"). May be empty
//    (then it is just "Chapter 3").
//  * summary: a short "what happened in this chapter", written by you or the AI.
//    It is only for you (the chapter list, Previously on…, the story book's
//    contents); it is never sent to the narrator as part of the story.
//
// A break goes away by itself when its message is deleted (ON DELETE CASCADE), or
// when the chat is deleted forever. Like bookmarks, a break belongs to one message,
// so a break on another version of the story only counts on that version.
//
// Only adds a table, so if another migration lands first this one can be renumbered
// (file name, version and its line in index.ts).

export const chaptersMigration = {
  version: 24,
  name: 'chapters',
  sql: /* sql */ `
    CREATE TABLE chapters (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      message_id      TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      title           TEXT NOT NULL DEFAULT '',
      summary         TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX idx_chapters_conversation ON chapters(conversation_id);
  `
}
