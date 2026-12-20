// Migration 8: personas (characters of your own that you play as).
//
// Your personas live in the app's library (personas.json), shared by every universe.
// The first time you play one in a universe, it is COPIED into that universe as a
// row in `characters`, marked as yours. From then on the copy belongs to this world:
// editing it here never changes the library persona or any other universe.
//
// Making the copy a normal character means the memory system already knows about
// you: it will not suggest you as a "new character", and relationships, world facts
// and knowledge about you can point at you like at anyone else.
//
//  * characters.is_persona: 1 for a copy of one of your personas.
//  * characters.persona_library_id: the library persona it was copied from. A
//    persona is copied into a universe at most once.
//  * conversations.persona_character_id: the persona you play in that chat now,
//    or NULL for a name typed just for that chat (user_name / user_persona).
//  * messages.persona_character_id: who you were playing when you wrote a message,
//    so switching persona later does not change who said what. It cannot be changed.

export const personasMigration = {
  version: 8,
  name: 'personas',
  sql: /* sql */ `
    ALTER TABLE characters ADD COLUMN is_persona INTEGER NOT NULL DEFAULT 0 CHECK (is_persona IN (0, 1));
    ALTER TABLE characters ADD COLUMN persona_library_id TEXT;
    CREATE UNIQUE INDEX idx_characters_persona_library ON characters(persona_library_id)
      WHERE persona_library_id IS NOT NULL;

    ALTER TABLE conversations ADD COLUMN persona_character_id TEXT REFERENCES characters(id);
    ALTER TABLE messages ADD COLUMN persona_character_id TEXT REFERENCES characters(id);

    CREATE TRIGGER messages_persona_fixed BEFORE UPDATE OF persona_character_id ON messages
    WHEN OLD.persona_character_id IS NOT NEW.persona_character_id
    BEGIN
      SELECT RAISE(ABORT, 'Who wrote a saved message cannot be changed.');
    END;
  `
}
