// Migration 28: a LoRA per character.
//
// A LoRA is a small add-on file for a local picture model that teaches it one
// character's look. Each character can name one (the file name in the picture
// program's loras folder), how strongly to use it, and its trigger words. Every
// local picture of that character adds it: portraits, expression packs and CGs.
// NovelAI can't use LoRAs, so it ignores this.
//
// One row per character that has a LoRA. No row = no LoRA.

export const characterLorasMigration = {
  version: 28,
  name: 'character_loras',
  sql: /* sql */ `
    CREATE TABLE character_loras (
      character_id TEXT PRIMARY KEY,
      lora         TEXT NOT NULL,
      strength     REAL NOT NULL DEFAULT 0.8,
      trigger      TEXT NOT NULL DEFAULT ''
    );
  `
}
