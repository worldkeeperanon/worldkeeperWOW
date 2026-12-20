# Worldkeeper architecture

This document explains how Worldkeeper is put together and why. It is written for
someone new to Electron, so it starts from the basics.

## 1. The three parts of an Electron app

An Electron app is really two programs working together:

| Part | Where it lives | What it can do |
| --- | --- | --- |
| **Main process** | `src/main/` | Runs Node.js. Opens windows, reads and writes files, talks to SQLite, calls AI servers. |
| **Renderer** | `src/renderer/` | The React user interface. It is basically a web page and, for safety, **cannot** touch files or databases. |
| **Preload** | `src/preload/` | A tiny bridge. It hands the renderer a short list of functions (`window.worldkeeper.*`), and nothing else. |

When you click "Create universe", the React code calls `window.worldkeeper.createUniverse(...)`.
The preload script forwards that over **IPC** (inter-process communication) to the main process,
which does the real work and sends back either the result or a readable error message.

The full list of allowed messages is in `src/shared/ipc.ts`. If something is not on that list,
the UI simply cannot do it. That is the main security boundary of the app.

## 2. Folder structure

```
worldkeeper/
├─ package.json              project info, dependencies and npm scripts
├─ electron.vite.config.mts  build settings for the three parts
├─ electron-builder.yml      settings for making a Windows installer (later)
├─ docs/ARCHITECTURE.md      this file
├─ tests/                    automated tests for the main-process logic
└─ src/
   ├─ shared/                code used by BOTH sides
   │  ├─ types.ts            shapes of the data (UniverseSummary, AppSettings, ...)
   │  ├─ ipc.ts              the list of allowed UI → main messages
   │  ├─ memoryFields.ts     the fields of each kind of memory (used by both sides)
   │  └─ validation.ts       name/description rules, checked on both sides
   ├─ main/                  the back end
   │  ├─ index.ts            app start-up, window creation
   │  ├─ ipc.ts              connects each IPC message to the code that handles it
   │  ├─ paths.ts            where data is stored on disk
   │  ├─ fileUtils.ts        safe file writing helpers
   │  ├─ universes/
   │  │  └─ universeManager.ts   create / list / open / close / delete universes
   │  ├─ database/
   │  │  ├─ connection.ts        opening SQLite, running migrations
   │  │  └─ migrations/          numbered database layout changes
   │  ├─ settings/settingsStore.ts   app-wide settings (settings.json)
   │  ├─ ai/connectionTest.ts        "Test connection" for OpenAI-compatible servers
   │  ├─ ai/chatCompletion.ts        sends a chat to the AI server and streams the reply
   │  ├─ memory/
   │  │  ├─ extractionPrompt.ts      asks the AI for facts, as JSON, with message numbers and quotes
   │  │  ├─ parseFacts.ts            reads and checks the AI's answer; drops anything unusable
   │  │  ├─ memoryRepository.ts      suggestions, scans, approving into the world tables
   │  │  └─ memoryService.ts         runs a scan (button or automatic)
   │  └─ chat/
   │     ├─ chatRepository.ts        saving chats, messages, branches and character cards
   │     ├─ promptBuilder.ts         turns a character card + history into the AI prompt
   │     └─ chatService.ts           runs a reply: prompt → stream → save
   │  ├─ context/
   │  │  ├─ contextRepository.ts     saving and finding "Story so far" summaries
   │  │  ├─ summaryPrompt.ts         asks the AI to write or update the summary
   │  │  └─ contextService.ts        the context refresh (rollover): memories → summary → save
   ├─ preload/
   │  ├─ index.ts            the bridge (window.worldkeeper)
   │  └─ api.d.ts            TypeScript description of that bridge
   └─ renderer/              the React UI
      ├─ index.html
      └─ src/
         ├─ App.tsx          top-level layout and navigation
         ├─ components/      sidebar, dialogs, toasts
         ├─ screens/         Library, Universe overview, Conversations, Settings
         ├─ styles/global.css   base styles + the default Midnight theme (all colours are variables at the top)
         ├─ styles/themes.css   Cursed Energy and Neon Grid: they swap those variables when <html data-theme> changes
         ├─ styles/cursed-dark.css  Cursed Energy Dark: dark paper on top of Cursed Energy (<html data-shade="dark">)
         ├─ styles/light-themes.css  shared fixes for the light themes (darker kind labels and names)
         ├─ styles/sakura.css   Sakura Academy (light, pastel school story), all its pages and VN mode
         ├─ styles/circus.css   Pastel Circus (light, candy big top), all its pages and VN mode
         └─ theme.ts            applies the theme chosen in Settings (saved as interface.theme in settings.json)
```

## 3. Where data is stored

Everything lives in one folder: `%APPDATA%\Worldkeeper\` (usually
`C:\Users\<you>\AppData\Roaming\Worldkeeper\`). Settings → Data → "Open in File Explorer" takes you there.

```
%APPDATA%\Worldkeeper\
├─ settings.json                  app-wide settings only, no world data
└─ Universes\
   ├─ 774792dd-0991-...\          one folder per universe
   │  ├─ universe.json            name, description, dates, per-universe settings
   │  └─ world.db                 this universe's SQLite database
   └─ d14db30c-d10d-...\
      ├─ universe.json
      └─ world.db
```

(Electron also keeps its own cache folders in `%APPDATA%\Worldkeeper\`; those are normal.)

**Why folders are named by id, not by name:** a universe called `Lord of the Rings: Redux?`
contains characters Windows does not allow in folder names, and renaming a universe would
mean moving its folder. A random id (a UUID) never changes and is always a safe folder name.

**Why the library is built by scanning folders:** there is no central list of universes that
could get out of sync. A universe exists if, and only if, its folder contains `universe.json`.
`universe.json` is written last when creating a universe, so a half-created folder (for example
after a crash) is simply ignored.

## 4. How project isolation works

Isolation is enforced in four layers:

1. **Separate files.** Each universe has its own `world.db`. There is no shared database that
   holds world data, so there is nothing to accidentally join across universes.
2. **One open universe at a time.** `UniverseManager` holds at most one database connection.
   Opening a universe always closes the previous one first. All future features (characters,
   chat, memory) must get their database through `requireOpenDatabase()`, so they can only ever
   see the universe that is currently open.
3. **Database stamp.** When a database is created, its universe id is written into a `meta`
   table inside it. On opening, Worldkeeper checks that the stamp matches the folder. If someone
   copies `world.db` from one universe into another, Worldkeeper refuses to open it.
4. **Safe ids.** Universe ids from the UI are checked against the UUID format before being used
   to build a path, so a malformed id can never point outside the Universes folder.

App settings (`settings.json`) contain only app preferences and the AI connection, never world data.

## 5. How databases are created and managed

**Driver.** Worldkeeper uses `node:sqlite`, the SQLite driver built into Node.js, which Electron
includes. This was chosen over the popular `better-sqlite3` package because `better-sqlite3`
is a *native module*: it must be compiled for the exact Electron version, which on Windows
needs Visual Studio Build Tools and often fails for beginners. `node:sqlite` needs no compiling.

**Creating a universe:**
1. Make the folder `Universes\<id>\`.
2. Create `world.db` and apply the database settings (below).
3. Run the migrations to build all the tables.
4. Stamp the database with the universe id.
5. Write `universe.json`. If any step fails, the half-made folder is removed.

**Database settings applied on every open:**
- `journal_mode = WAL`: changes are written to a log first, which protects against corruption
  if the app crashes or the PC loses power. You will see `world.db-wal` and `world.db-shm`
  files next to the database while it is open; that is normal.
- `foreign_keys = ON`: SQLite only checks links between tables when this is switched on.
- `busy_timeout = 5000`: if antivirus briefly locks the file, wait instead of failing.

**Migrations.** The database layout will change as features are added. Each change is a
numbered *migration* in `src/main/database/migrations/`. SQLite stores a number called
`user_version` in each file to record which migrations it has run. When a universe is opened,
any newer migrations are applied inside a transaction (all or nothing). Before upgrading an
existing database, a backup copy is saved as `world.backup-v<N>-<time>.db`. If a database is
*newer* than the app (made by a later Worldkeeper), it is not opened.

Rule for the future: never edit a migration that has shipped; always add a new one.

**Closing and deleting.** The database is closed when you close the universe, open another, or
quit. Deleting first closes it (Windows will not delete an open file), then moves the folder to
the **Recycle Bin**, so a mistaken delete can be undone.

## 6. The foundation tables

All of these are created now but stay empty until later milestones.

| Table | Purpose |
| --- | --- |
| `characters`, `locations`, `factions`, `lore_entries` | The things in the world. Flexible extra fields go in a JSON `details` column. |
| `relationships` | Links between characters and/or factions, with the events that started/ended them. |
| `events` | The world's history. **Append-only**: triggers refuse to delete or rewrite an event. A correction is a new event; the old one is marked `superseded`. |
| `event_participants` | Who and what took part in each event. |
| `world_state` | Current facts ("season = winter"), **versioned**: a change adds a new row and points the old one at it, so every past value is kept. Only one current value per fact is allowed. |
| `character_knowledge` | What each character knows or believes, which may differ from the truth. |
| `conversations`, `messages` | The roleplay itself. Messages can later branch (rerolls) via `parent_message_id`. |
| `memory_proposals` | AI-suggested permanent changes, waiting for your approval (`pending` → `approved`/`rejected`). |
| `source_refs` | Where a memory came from: a message, lore entry, event, or you. Any record can have several. |
| `record_history` | A before/after copy of every change to memory records. Itself permanent. |
| `meta` | Facts about the database, such as which universe it belongs to. |

How the core principles map onto this:

- *AI changes need approval* → the AI will only ever write to `memory_proposals`; approved
  proposals are applied by the app, which records them in `record_history`.
- *History is never silently overwritten* → `events`, `world_state` and `record_history` are
  protected by triggers; other records are archived (`archived_at`) instead of deleted.
- *Memories have source references* → `source_refs`, plus `source_message_id` on proposals.

## 7. Likely technical problems (and what was done about them)

| Problem | What happens | How it is handled |
| --- | --- | --- |
| Native SQLite modules | `better-sqlite3` must be rebuilt for Electron; on Windows this needs Visual Studio Build Tools and breaks on Electron upgrades. | Use the built-in `node:sqlite`. Nothing to compile. |
| `node:sqlite` is newer | It is still marked "experimental" in Node, so its API could change. | All database access is in `src/main/database/`, so a switch later would touch few files. |
| Files locked on Windows | Windows will not delete or rename files that are open, and antivirus can lock files briefly. | Close the database before deleting; `busy_timeout`; retry when replacing files. |
| Crashes mid-write | A half-written `universe.json` or `settings.json` would be unreadable. | Files are written to a `.tmp` file and then renamed over the original (atomic write). |
| Two copies of the app | Two windows writing the same database could corrupt it. | Only one copy can run; starting a second one focuses the first. |
| Database layout changes | Old universes must keep working after updates. | Numbered migrations, a backup before upgrading, refuse databases from newer versions. |
| Long Windows paths | Paths over 260 characters can fail. | Data lives in short paths under `%APPDATA%`; folder names are fixed-length ids. |
| API keys | Keys in plain text could leak. | Encrypted with Windows' own protection (DPAPI via Electron `safeStorage`); the UI never receives the key. |
| OneDrive / cloud sync | Syncing a database while it is open can corrupt it. | Data is in `%APPDATA%`, which is not synced by default. Avoid moving it into OneDrive. |
| Security of the UI | If the UI could run Node code, any bug could touch your files. | `contextIsolation`, `sandbox`, no `nodeIntegration`, strict Content-Security-Policy. |

## 8. Milestone 2: roleplay chat

### How a reply travels

```
You press Send
  → UI: window.worldkeeper.sendMessage(...)      the message is saved first
  → UI: window.worldkeeper.generateReply(...)
      → main: ChatService.generate
          1. reads the chat's visible branch and its character card
          2. promptBuilder makes the prompt (character card as a "system" message,
             then as much recent history as fits in the context size)
          3. chatCompletion POSTs to {base URL}/chat/completions with stream: true
          4. each piece of text is sent to the window as a 'chat:stream' event
          5. when the reply is finished (or Stop is pressed) it is saved as a new message
  → UI shows the saved reply
```

The AI request is made by the **main process**, not the UI. That keeps the API key out of the
UI entirely, and avoids browser security rules (CORS) that would block calls to KoboldCpp.

`/v1/chat/completions` is the standard OpenAI chat format. KoboldCpp, LM Studio, Ollama,
OpenRouter and OpenAI itself all understand it, so one code path serves them all. Settings offers each as a server type (`shared/aiServers.ts`: address, whether a model name is needed, tips); only KoboldCpp gets the extra sampler dials. KoboldCpp
applies the right chat template for the loaded model itself.

### Messages form a tree (migration 2)

Every message stores `parent_message_id`, the message it follows. Usually that makes a straight
line. But:

- **Reroll** = ask the AI again for the same parent. The new reply is a *sibling* of the old one.
- **Edit** = save the edited text as a new sibling of the original (`revision_of_id` points back).
- **Delete** = permanently remove a message and every message below it in the tree (they were
  replies to it). Its siblings, the other versions, are kept. (Early builds had "Hide", which set
  `archived_at`; such messages stay hidden.)

```
greeting
└─ "Keep the change."            ← your message (1/2)
│  ├─ "Generous tonight…"        ← reply version 1/2
│  └─ "Two coins buys a seat…"   ← reply version 2/2 (reroll)
└─ "Quiet night?"                ← your edited message (2/2)
   └─ "We'll be across…"
```

The conversation's `active_leaf_id` remembers the last message of the branch on screen.
Walking up the parent links from it gives the visible chat. Switching to another version picks
that sibling and then follows its newest replies down, so everything after it comes back too.

Database triggers refuse to change a message's text, role or position. So "history is never
silently overwritten" is guaranteed by the database itself, even if a future bug in the app tried to.

### Deleting on purpose (migration 3)

"Never silently overwritten" is about the app changing things behind your back. Deleting something
you chose to delete is different, so it is allowed, but only on purpose:

- Triggers on `messages` and `conversations` refuse every DELETE unless the `meta` table holds
  `allow_delete = '1'`. The app sets that flag, deletes, and removes the flag again, all inside one
  transaction (`withDeletesAllowed` in chatRepository.ts). A stray DELETE from a bug is still refused.
- **Chats** are deleted in two steps. Delete moves a chat to **Recently deleted** (its `archived_at`
  is set; nothing is removed). From there it can be restored, or deleted forever, which removes the
  chat and all its messages.
- **Messages** are deleted at once after a confirmation, together with the replies below them.
- If a saved memory (a `source_refs` row, a memory proposal, character knowledge or an event)
  uses a message or chat as its source, deleting it is refused, so no memory loses its source.
  Nothing creates such links yet; this protects the memory features of later milestones.

### Character cards

The AI's character is a normal row in the universe's `characters` table: name in `name`,
description in `summary`, and personality, scenario, greeting and example dialogue inside the
JSON `details` column. Using the real characters table (rather than a separate "card" table)
means the memory features of later milestones can attach facts and relationships to the same
character. Each save writes a before/after copy to `record_history`.

`{{char}}` and `{{user}}` in a card are replaced with the character's name and yours, the same
convention other roleplay frontends use, so cards can be pasted in.

### Fitting a long chat into the context

Models can only read a limited amount of text at once (the *context size*). Before each reply,
the prompt builder keeps the character card, reserves room for the reply (*max reply length*)
and then adds messages from newest to oldest until the space runs out. Tokens are estimated as
about 3.5 characters each; this errs on the safe side because the real count depends on the
model. Dropped messages are only left out of the prompt; they stay saved.

### Isolation during a reply

A reply can take a while. If you close or switch universe while it is being written, the
request is cancelled, and ChatService checks that the same universe is still open before saving.
A reply can therefore never be saved into the wrong universe.

### Problems to expect

| Problem | Handling |
| --- | --- |
| KoboldCpp not running | A clear "Could not reach the AI server" message; nothing is saved. |
| Server ignores streaming | If the answer is plain JSON instead of a stream, it is read in one go. |
| Wrong base URL (missing `/v1`) | HTTP 404 is explained as "check the base URL". |
| Token estimate is off | Lower the context size in Settings a little if a model complains about length. |
| App closed mid-reply | The unfinished reply is lost (it is only saved when complete or stopped). Your own message is already saved. |

## 9. Milestone 3: memory

### The flow

```
Find memories (or an automatic scan after N new messages)
  → MemoryService.scan
      1. takes the chat's visible branch and skips what earlier scans already read
      2. extractionPrompt: rules + the KNOWN names + a few earlier messages for context
         + the new messages numbered #1, #2, ...
      3. the AI answers {"facts":[ {type, fields..., message: 3, quote: "..."} ]}
      4. parseFacts checks every fact (see below); good ones become rows in
         memory_proposals with status 'pending'. NOTHING is written to the world tables.
  → Memory review screen: Approve / Edit then approve / Reject
  → MemoryRepository.approve, in ONE transaction:
      - writes the record (characters, locations, events, world_state, ...)
      - writes a source_refs row per source message, with the quoted words
      - writes record_history (before/after copy, linked to the suggestion)
      - marks the suggestion 'approved' (and stores your edited version, if any)
```

### How the rules are kept

| Rule | How |
| --- | --- |
| AI changes need your approval | The scanner can only insert into `memory_proposals`. The world tables are written only by `approve()`, which only runs from the Approve button. |
| History is never silently overwritten | The AI's original suggestion (`payload`) can't be changed (trigger); edits go in `edited_payload`. A reviewed decision can't be changed (trigger). World state changes add a new row and point the old one at it. Existing characters get new information added as notes; their summary/card text is not replaced. Every approval writes `record_history`. |
| Every memory has a source | A fact must name a message and quote it. The quote is looked up in the messages (ignoring capitals, curly quotes and spacing). If the quote is in a different message than the number given, the message containing it is used. If it isn't found anywhere, the named message is used, the excerpt is the start of that message (not the AI's made-up quote), and the review card says "not an exact quote". A fact with neither is dropped. |
| No information crosses universes | Like chat, everything goes through `requireOpenDatabase()`. The KNOWN list comes from the open universe only. If the universe is closed or switched during a scan, the scan is cancelled and its answer is not saved. |

### Reading messy AI answers

Local models often wrap JSON in ``` fences, add a sentence before it, leave trailing commas, write
`<think>` sections, or run out of reply length halfway. `extractJson` handles all of these: it
strips thinking and fences, takes the outermost `{...}` or `[...]`, removes trailing commas, and if
the answer was cut off it keeps the facts that were complete. Each fact is then checked: known type
(a few synonyms like "place" or "person" are accepted), required fields filled in, and a source.
The same fact twice becomes one suggestion with both sources. Anything else is counted as
"skipped" and shown in the result message. The raw answer is kept in `memory_scans.raw_response`
for troubleshooting.

### Which messages a scan reads

`memory_scans` logs each run with the last message it read. A scan always starts right after the
last read message on its branch, so a message counts as read if it is that last message or above it
in the tree. Switching to another version of a message makes the new branch unread from where it
splits off. If the new messages don't all fit in the context size, the oldest are read first and the
result says how many are left. The AI gets up to a third of the context (max 2048 tokens) for its
answer, because a JSON list of facts is longer than a chat reply.

### Names

Names are matched by the app, not trusted from the AI: case is ignored, as is a leading "the", and
character aliases count. If the AI suggests a character that already exists, the card says
"adds to Mira" and approving adds the new information as a note (or fills in an empty summary) and
merges new aliases. A relationship, world-state fact or character knowledge about someone who isn't
saved yet can't be approved until they are; the card warns you. Events keep unknown names readable
in their details.

### Deleting

A message or chat that an approved memory came from can't be deleted. Pending suggestions based on a
deleted message are withdrawn (status 'superseded', with a note) and keep their quoted words in the
review history.

### Migration 4

Adds `memory_scans`, and on `memory_proposals` the columns `kind`, `sources` (JSON list of
`{messageId, excerpt, verified}`), `edited_payload` and `scan_id`, plus the two protecting triggers.

### Problems to expect

| Problem | Handling |
| --- | --- |
| Model ignores the JSON format | "The AI did not answer with the expected JSON list of facts"; nothing saved, the messages stay unread so you can try again. |
| Model invents quotes | Excerpt falls back to the real message text and the card says "not an exact quote". |
| Model suggests things already saved | They are shown as "adds to …"; reject them if they add nothing. |
| Scan and chat at the same time on KoboldCpp | KoboldCpp handles one request at a time, so the reply waits for the scan. Automatic scans are off by default. |
| Long chats | Read over several scans, oldest first. |

Not built yet: feeding saved memories back into chat replies, and editing or archiving saved
records by hand (a world editor). Both build on these tables.

## 10. Milestone 4: the narrator

Worldkeeper is built around a **narrator**, not a character card. The AI is the voice of the
world: it describes what happens and speaks for every character, except the one you play.
(Design choice: one narrator per universe, and new chats are always narrator chats.)

### Where things live

| What | Where |
| --- | --- |
| The narrator (premise, style, default opening, "use memories") | `narrator_profile`, one row per universe database. Every save is copied to `record_history`. |
| Chat type | `conversations.mode`: `'narrator'` for new chats, `'character'` for chats made before this update (they keep working). |
| Who you play | `conversations.user_name` and `conversations.user_persona`. Both can be changed at any time from the name button in the chat header; the old values go to `record_history`. Messages already written are not changed. |

### The prompt (`buildNarratorPrompt` in `src/main/chat/promptBuilder.ts`)

1. The narrator's role, and the rule never to write the player's words or actions.
2. The reply format: blocks labelled `(Narrator)` or `(Character name)`, with an optional
   `(action)` line and speech in quotes.
3. The universe description, the world premise, the narrating style, and who you play.
4. **Saved memories** (if switched on): approved facts from World memory, one line each, using at
   most a third of the free context. World state and characters go first; events go last, newest
   first, so the oldest events are the first left out.
5. As much of the chat as fits, newest kept.

So memories now feed back into replies. Nothing new is written to the world by this: memories are
still only created through Memory review.

### Showing replies (`src/shared/narration.ts`)

`parseNarration` splits a reply into blocks by its labels. It accepts `(Name)`, `[Name]`,
`**Name:**` and `Name:` lines. A bracketed line straight after a label is an action, not a new
speaker, and a label must look like a name (capital letter, at most five words, no commas or full
stops). Each character gets a colour from their name, so the same character always has the same
colour. A reply with no labels is shown as plain text, as before.

### Migration 5

Adds `narrator_profile` (with one empty row and a trigger that stops it being deleted), and the
columns `conversations.mode` and `conversations.user_persona`.

### Problems to expect

| Problem | Handling |
| --- | --- |
| Model forgets the labels | The reply is shown as plain text; nothing breaks. Reroll, or add "always use the (Name) labels" to How to narrate. |
| Model writes your character's lines | The prompt forbids it, but small models slip. Edit the reply (saved as a new version) or reroll. |
| A one-word action like (Sighs) after a blank line | Can be read as a speaker called "Sighs". Rare; it only affects how it looks. |
| Many memories, small context | Lower-priority memories are left out; raise the context size in Settings if your model allows it. |

## 11. Importing character cards and lorebooks

The **Import card or lorebook** button on the Narrator page reads files from other roleplay apps,
so you don't have to type a world in by hand. No AI is involved: these are tidy formats, read
directly by `src/main/import/cardParser.ts`.

| File | How it is read |
| --- | --- |
| Character card PNG | The card is hidden in the picture as a text chunk, `chara` (version 2) or `ccv3` (version 3), holding base64 JSON. Version 3 wins if both are there. |
| Character card JSON | `{ spec, data: {...} }` (versions 2 and 3) or the older flat `{ name, description, first_mes }` / `{ char_name, char_persona }`. A card's own lorebook (`character_book`) comes too. |
| Lorebook JSON | World info files (`{ entries: { "0": {...} } }`) and card-style books (`{ entries: [...] }`). Entries switched off in the original start as "Don't import". |

### Two steps, nothing saved until you say so

1. **Preview** (`ImportService.preview`): the main process opens the file picker, reads the file and
   shows what is in it. Nothing is saved. The preview remembers which universe it was made in.
2. **Confirm**: you choose what the card is (the world/narrator, one character, or ignore it) and what
   each entry should become (lore, character, place, group, or skip).
   - Entries become **suggestions in Memory review**, marked "imported from <file>". The file's
     contents are kept in the `imports` table (unchangeable), and each suggestion points at it as
     its source, so approved memories show the file they came from.
   - For a world card, the description/scenario, personality and first message are **filled into the
     Narrator form** (added after what is there). You check them and press Save narrator. `{{char}}`
     becomes "the narrator".
   - A confirm is refused if the open universe changed since the preview (isolation).

### A new version of an earlier file (update from lorebook)

When the universe already has memories from an earlier import, the preview lists those files
(`earlierImports`) and the dialog asks whether the new file replaces one of them (it guesses yes when
the file names match). If you pick one (`ImportConfirm.replacesImportId`):

- The old file's **lore, relationships, events, world state and character knowledge** are moved to
  Removed straight away (`MemoryRepository.removeImportedFacts`), because the new file brings its own.
  A memory that also has a chat or another file as a source is left alone. They can be restored.
- **Characters, places and groups are never removed.** The new suggestions carry a hidden mark
  (`__replace` in the stored payload; `cleanFields` drops it everywhere else). Approving one that
  matches an existing record replaces its summary instead of adding a note, so the record, its id,
  its portraits, expressions and backgrounds stay. The old text is in its History. Notes added from
  chats are kept. Memory review shows these as "replaces X's text".

This exists so a reworked lorebook (for example a big fan-world lorebook) can be swapped in
without losing NovelAI pictures made for its characters.

### Lore

Lore entries are a new memory kind, `lore`, saved in the `lore_entries` table (title, category,
content, keywords). They appear under **World memory → Lore**. Approving lore with a title that already
exists adds the new text and keywords to it; the old version is kept in `record_history`.

The narrator is given lore with the other memories, picked by scene (see section 12).

### Migration 6

Adds `imports` (id, file_name, format, raw_json), with triggers that stop it being changed or deleted.

## 12. Picking memories by scene, and removing memories

### Which memories the narrator reads (`src/main/chat/memoryPicker.ts`)

A world can hold far more memories than fit in the context. Instead of sending everything in a fixed
order, each reply ranks memories by the **scene**: the "now" parts of the Story so far summary (current scene, who is present, what is going on; not its long history) plus the last 8 messages.
(Your persona used to count too, but it names everyone you know, so all of them came in on every reply.)

1. **Always:** facts about the world as a whole (world state with no subject).
2. **Mentioned:** characters, places, groups and lore named in the scene, by name, other names or keywords
   (whole words, capitals ignored).
   A part of a name ("Fushiguro") only counts on its own, not inside someone else's full name.
3. **Connected:** beliefs, current facts and events that involve anything mentioned (events in short),
   and relationships whose two sides are both in the scene (you always count as there). A character's
   other relationships are already in their own entry.
4. **Fits the scene:** memories found by meaning or keywords even though nothing names them (added
   later, see section 20). Sent **in short** (first sentences, up to 280 letters).
5. **Recent story:** the five newest events, also in short.
6. **Everything else**, only if ALL of it fits (a small world). Otherwise none of it: filling the
   leftover room made a new story start with the context 43% full (2026-12-10).

Steps 1 to 5 go under "Relevant right now", step 6 under "Also known". The memory budget is still about
a third of the room left after the instructions. A small world is sent completely. In a big one, what
the scene is about goes first and unrelated memories are left out. No extra AI call is needed.

### Removing memories (migration 7)

Each card on the World memory page has a remove button. Removing sets `archived_at`. The memory is hidden,
the narrator stops seeing it, and the name no longer matches when suggestions are reviewed. Nothing is
erased: it appears under the **Removed** tab and can be restored. Every remove and restore is written to
`record_history`. When a character, place or group is removed, relationships, beliefs and facts about it
are hidden too, and they come back with it.

Migration 7 adds `archived_at` to `events`, `world_state` and `character_knowledge` (the other memory
tables already had it). Their protective triggers only stop the text being rewritten, so this column can change.

## 13. The world editor

The World memory page is also the world editor. Each tab has an **Add** button, and each entry has
**Edit** and **History** buttons. The sidebar's Characters, Locations, Factions and Lore items open
the page at that tab. A search box looks through every tab at once, and the "connected" button on a
character, place or group searches for its name, which shows its relationships, events and facts.

The code is `src/main/memory/worldEditor.ts`. It reuses `MemoryRepository.apply()`, the same function
that saves approved suggestions, so a hand-made memory is stored exactly like an approved one.

How it keeps the project's rules:

| Rule | How |
| --- | --- |
| AI changes need your approval | Your own edits *are* your approval, so they skip Memory review. The AI still only writes suggestions. |
| Memories carry a source | A hand-made memory gets a `source_refs` row of type `user` with "Added by you". An edit adds "Edited by you". |
| History is never overwritten | Every add and edit writes a before/after copy to `record_history` with `changed_by = 'user'`. |
| Events and facts are permanent | Events, world state and character knowledge are never rewritten. An edit adds a new row and points the old row at it (`superseded_by_event_id` / `superseded_by_id`). The new version keeps the old one's sources and its place in the story order. |

Characters, places, groups, relationships and lore are changed in place, because their old values are
already kept in `record_history`. Notes added by later approvals (`details.memoryNotes`) are shown in the
Summary box when you edit, and become part of the summary when you save.

**History** lists every version, newest first, with who made it (you, the AI, or an import). "Use this
version" saves an old version again as the newest one, so going back is itself a change in the history.

No database change was needed: everything uses tables and columns from earlier migrations.

## 14. Personas

A persona is a character of your own that you play as. The **Personas** page (under Library in the
sidebar) is where you make them. Personas are **shared by every universe,
but copied in when used**.

### Two places, on purpose

| Where | What | File |
| --- | --- | --- |
| Your library | Every persona you have made: name and description. Not part of any universe. | `personas.json` in the app's data folder, read by `src/main/personas/personaStore.ts` |
| Inside a universe | A copy of a persona, made the first time you play it there. | A row in that universe's `characters` table with `is_persona = 1` |

The copy is what the story uses. If your character loses an arm in one world, you edit the copy there,
and the library persona and every other universe stay as they were. Editing the library persona only
affects universes that have not copied it yet. This keeps the rule that nothing crosses between
universes: the only thing that ever travels is the persona you made yourself, and only once, when you
choose to bring it in.

### Why the copy is a normal character

Making the copy a row in `characters` means the memory system already knows you:

* Find memories lists your personas as **player characters** and is told never to suggest them as new
  characters. If the AI does it anyway, `withoutPlayers()` in `memoryService.ts` drops that suggestion.
* Relationships, world facts and knowledge about you ("Mira is Kai's sister") can be approved, because
  "Kai" is a character that exists in this world.
* The copy shows up under Characters in World memory, labelled "Your persona", with its full history.

### Chats

* `conversations.persona_character_id` is the persona you play in a chat now. When it is empty, the
  chat uses the name typed just for it (`user_name` / `user_persona`, as before).
* `messages.persona_character_id` records who you were playing when you wrote each message. A trigger
  stops it from ever changing. So switching persona halfway through a story does not change who said
  what, and an edited copy of your message keeps its original writer.
* When you have switched persona, older lines written as someone else are sent to the narrator with a
  `(Name)` label, the same format the narrator uses, so it does not mix the two characters up.
* The New story window and the "You in this chat" window share one component, `PersonaFields.tsx`:
  a "Play as" dropdown plus the name and description boxes. Changing the boxes while a persona is
  picked saves the change to that persona's copy in this universe.

### Migration 8

Adds `characters.is_persona`, `characters.persona_library_id` (a persona is copied into a universe at
most once), `conversations.persona_character_id`, `messages.persona_character_id`, and the trigger
that keeps a message's writer fixed. Older chats keep working with their typed name.

Deleting a persona from the library never touches universes: copies stay, marked "No longer in your
library" on the Personas page.

## 15. Portraits and picture galleries

Every persona can have a **gallery** of pictures, and one of them is its **portrait**. The portrait
shows on the Personas page, in the persona pickers, in the chat header, and beside the messages you
wrote as that persona.

**Where the pictures live.** Pictures follow the same rule as personas: the library has its own,
and each universe has its own copies.

| Owner | Files | The list of pictures | The portrait choice |
| --- | --- | --- | --- |
| A library persona | `%APPDATA%\Worldkeeper\Images\<picture id>.png` | `Images\images.json` (`LibraryImageStore`) | `portraitImageId` in `personas.json` |
| A character in a universe | `Universes\<id>\images\<picture id>.png` | the `images` table in that universe's `world.db` (migration 9) | `characters.portrait_image_id` |

The first time a persona is played in a universe, its pictures are **copied** into that universe's
folder (and the library's portrait choice comes along). From then on the universe's pictures are
separate: adding, deleting or changing the portrait in one place never changes the other. If you add
pictures to the library persona later, the gallery of the copy has a **Copy new pictures from library**
button, which brings in only the pictures that universe doesn't have yet (a picture you deleted there
is not brought back).

**Why files are named by a random id.** Two pictures both called `portrait.png` can't overwrite each
other, and a file name can never point outside the folder. The original name is kept for display.

**How the UI shows a picture without file paths.** The window may not read files from disk. Pictures
are served through a private address scheme, `wk-image://` (`src/main/images/imageProtocol.ts`):

- `wk-image://library/<picture id>`
- `wk-image://world/<universe id>/<picture id>`: only answered while that universe is open, so
  universes stay isolated here too.

The handler looks the id up and serves only files Worldkeeper saved itself. The window's Content
Security Policy allows `wk-image:` images and nothing else new.

**Formats and limits.** PNG, JPG, WebP and GIF (animated GIFs keep moving), up to 20 MB each and 50 at a
time. The file's first bytes are checked, not its name, so a renamed file that isn't really a picture
is refused. Pictures are stored exactly as added, never resized or re-compressed.

**Deleting (to "Recently deleted" in the app).**

- Deleting a picture moves it to **Recently deleted** on the Personas page (`deleted_at` / `deletedAt`
  is set; the file stays). If it was the portrait, the next picture becomes the portrait.
- Deleting a library persona moves the persona to Recently deleted with all its pictures. Restoring
  brings everything back. A new persona may have taken its name meanwhile; then you're asked to rename
  that one first.
- **Delete forever** removes the files from disk. Only things already in Recently deleted can be
  deleted forever.
- Changing a universe character's portrait writes the old row to `record_history`, like every other
  change to world data.

**Ready for expressions later.** Every picture has a `kind` (`gallery` now; `expression` is reserved)
and a `label` (for example "smiling"). Pictures belong to a *character*, not specifically to a persona,
so world characters can get portraits and expressions without changing the storage. Nothing about
expressions is built yet.

Code: `src/main/images/` (`imageFiles.ts` checks, `libraryImages.ts`, `worldImages.ts`,
`imageService.ts` ties both together, `imageProtocol.ts`), and in the UI `GalleryDialog.tsx`,
`PersonaBinDialog.tsx` and `Portrait.tsx`. Tests: `tests/images.test.ts`.

### Portraits for world characters

World characters use exactly the same storage as persona copies: the `images` table and the
universe's own `images\` folder. No new migration was needed (the database stays at version 10).

- **World memory → Characters.** Every character card shows its portrait (or a coloured initial).
  Click it, or the pictures button, to open the same gallery window personas use.
- **Recently deleted pictures.** Deleted pictures of a universe's characters are listed on the
  Characters tab (a button appears when there are any), where they can be restored or deleted forever.
- **In chats.** When a narrator reply has a `(Name)` block, the chat looks the label up in the list
  of characters with a portrait (`listCharacterPortraits`, `WorldImageRepository.portraits()`) and
  shows the face beside their lines. Click it to see it full size. The lookup is
  `src/shared/characterMatch.ts`: full name or alias first, then a lone first name ("Mira" means
  "Mira Vale"), then a label containing a full name. If two characters fit, no portrait is shown,
  because no picture is better than the wrong one. Removed characters are left out.
- **Path to expressions.** The planned expression system plugs in at the same spot: match the
  speaker with `matchCharacter`, then pick one of that character's pictures with
  `kind = 'expression'` and a `label` such as "smiling", falling back to the portrait.

Code: `WorldMemoryScreen.tsx`, `WorldPictureBinDialog.tsx`, `RoleplayText.tsx` (`NarratedText` and
`CharacterPortraitsContext`). Tests: `tests/images.test.ts`, `tests/characterMatch.test.ts`.

## 16. Context refresh (automatic context rollover)

A model can only read a certain number of tokens at once (the *context size* in
Settings). A roleplay keeps growing, so sooner or later the whole chat no longer fits.
Before this feature, the oldest messages simply fell out of what the AI read. Now
Worldkeeper **refreshes the context** instead.

**What a refresh does** (`src/main/context/contextService.ts`):

1. Checks that every message it will cover is saved. Messages are saved the moment
   they finish, and a refresh never runs while a reply is being written, so this is a
   safety check rather than a step that waits.
2. Runs Find memories on unread messages (if "Look for memories before each refresh"
   is on). New facts become suggestions in Memory review. **The refresh does not wait
   for you to approve them.** Until you do, the AI does not see them as memories; the
   summary is what keeps those events in the story.
3. Asks the AI to write the **Story so far** summary: the current scene, who is
   present and where, the conversation in progress, unfinished actions, the current
   circumstances, then the earlier story. A new summary continues the previous one.
   If the stretch to sum up is too long for one request, it is done in pieces.
4. Saves the summary as a new row in `context_summaries`.

**What the AI gets afterwards** (`ChatService.preparePrompt`): the narrator
instructions, premise and persona, memories picked for the scene, the summary, and
only the messages after the summary (at least the newest *Recent messages to keep*).

**What it never does:** create a new chat, hide messages, or delete anything. The chat
on screen and in the database is exactly the same. A thin "Context refreshed here"
line shows where the summary ends.

**When it happens.** After each reply, the size of the next prompt is estimated
(without trimming anything) and compared with the room available: context size minus
reply length minus the *safety margin*. Past the threshold (75% by default) a refresh
starts in the background. Starting before the context is completely full gives a slow
model time to finish while you read and type. An automatic refresh also needs at least
4 new messages beyond the kept ones, so it cannot repeat every turn.

**If you send while a refresh runs** (the reply waits): your message is saved at
once, the reply waits for the refresh and then uses the new summary. A banner shows
progress, with **Skip refresh** to cancel it and reply with the old context.
`ChatService.beforeGenerate` is the hook that makes a reply wait.

**Branches.** A summary records its *cut message*: the last message it covers. It is
only used on a branch that contains that message. If you reroll or edit an older
message, the new branch uses an older summary (or none), so it never gets a summary of
events it does not have.

**History is kept** (migration 10):
- Summary rows can never be changed (a trigger refuses it). **Edit** in Story so far
  saves a new version (`kind = 'edit'`) that points at the one it replaced.
- `source_message_ids` lists the messages each version newly summed up, and
  `raw_response` keeps the AI's exact answer.
- `cut_message_id` is deliberately not a foreign key: deleting that message later
  keeps the summary, which simply stops matching any branch.
- Rows are only removed when their chat is deleted forever.

**Isolation.** Summaries live in the universe's own `world.db`. A refresh still running
when the universe is closed or switched is cancelled and saves nothing.


## 17. The Timeline

The Timeline page (sidebar → Timeline) shows the story in order: every event, with the world-state changes that came with it, from "From the start" down to "Now". It is a different view of World memory, not a new store: there is **no new table and no migration** (the database stays at version 10).

### Where things live

- `src/main/memory/timeline.ts`: builds the list (`Timeline.build()`) and moves events (`Timeline.moveEvent()`).
- `src/renderer/src/screens/TimelineScreen.tsx` and `styles/timeline.css`: the page.
- IPC: `timeline:get` and `timeline:move-event`.

### What goes where

- **Events** are shown in story order (`events.sort_order`). Only current versions are shown: an edited event shows once, with an "edited" label, in the same place as before. Removed events are hidden.
- **World changes**: every row of `world_state` is one change ("set to winter", or "winter → spring"). A change is placed right after the event that was saved most recently before it, because that is what was happening in the story when the world changed. If the change was saved with a starting event (`valid_from_event_id`), it goes after that event instead. Changes saved before any event go under "From the start". A fact you removed is hidden with its whole history, the same as on World memory.
- Edits never move things in time: an edited event keeps the time of its first version.

### Moving events

The arrows on an event move it one place earlier or later. This only changes `sort_order` (the triggers still stop the text being rewritten), and each move is written to `record_history`, so the event's History shows "Moved on the Timeline". World changes that belong to an event move with it. Moving is switched off while the page is filtered, so an event never jumps over something you can't see.

### Filters

"Everything / Events / World changes", a chat picker (based on the chat an event was found in and on the messages its sources quote), and a search box. Clicking a place or a name on an event searches for it.

## 18. Visual novel mode

The **Visual novel** button in a chat's header shows the same chat as a game-like
scene. It only changes how messages are *shown*: nothing is hidden, deleted or
rewritten, and the **Chat view** button switches back to the normal list. The choice
is saved in `settings.json` (`interface.chatLayout`: `classic` or `novel`) and applies
to every chat.

- **Pages** (`src/shared/novelScene.ts`, `buildPages`): a narrator reply is cut at its
  speaker labels and again at blank lines, so the text box shows one speaker's
  paragraph at a time. Your own message is one page per paragraph.
- **Cast** (`castFor`): the characters on the stage for a page are everyone in the
  *scene*: whoever spoke, or was named by the narrator (if they have a portrait), in the
  last six messages (`SCENE_MESSAGES`). So a group stays on stage together, and someone
  who has been quiet for about three exchanges steps off. Names are matched with `characterMatch.ts`, the same
  matching that puts portraits beside (Name) blocks. At most four; the speaker always
  stays. Characters without a portrait get a silhouette with their initial.
  While the narrator talks the stage is empty: the narrator has no face, and labels
  like (Narrator), (The Narrator) or (Narration) never get a portrait (`isNarratorLabel`).
- **Screen** (`components/NovelView.tsx`, `styles/novel.css`): the stage, the text box
  (click, Space, Enter or → for the next page, ← to go back, a short typewriter effect),
  and after the last page your input. Reroll, edit, delete and the ‹ › version arrows
  work on the message of the page on screen; editing opens a small window.
- **Backlog**: the scroll button, or scrolling up with the mouse wheel, opens a list of
  every page read so far. Clicking a line goes back to it. Esc or right-click closes it.
- Right-click (outside the backlog) hides the text box to look at the scene.
- Each theme restyles it in `novel.css`: Midnight (soft glow), Cursed Energy (parchment
  box, brush-stroke name tags), Neon Grid (grid floor, angled box, gold for you).

### Expressions (`src/shared/expressions.ts`)

A picture can carry an expression label ("happy", "angry", or anything typed). In the
`images` table that is `kind = 'expression'` plus `label` (both existed since migration 9,
so no migration was needed); library pictures keep the same two fields in `images.json`,
and they are copied into a universe with the picture. The pictures window has a box under
each picture to set it (`image:set-expression`).

Which picture to show is decided with no extra AI call, so it works with a local model:

1. **The narrator's tag.** For characters with expression pictures, the narrator prompt
   lists their expressions and asks for a tag after the label: `(Mira) [angry]`
   (`expressionSection` in `promptBuilder.ts`; your own character is never listed). The
   parser (`labelParts` in `narration.ts`) also accepts `(Mira, angry)`, `(Mira: angry)`,
   `(Mira - angry)` and `(Mira | angry)`, and keeps the tag out of the shown name. A tag
   word that isn't one of hers but means the same ("furious") is mapped onto one she has.
   Settings → Interface → *Ask the narrator to tag expressions* (`interface.expressionTags`)
   turns the request off.
2. **A guess from the words**: action lines and text outside "quoted speech" are checked
   against each expression's word list ("grins" → happy). For a narrator paragraph, a
   sentence naming exactly one character can change that character's face.
3. Otherwise the **portrait**.

On the stage a character keeps their expression while others talk, and goes back to the
portrait when they speak again in a new message with no tag or guess. The normal chat view
uses the same choice for the small picture beside each (Name) block.

## 19. World & lore, and ready-made narrators

The Narrator page now has three tabs:

- **Style**: a gallery of ready-made narrators (Classic storyteller, Dark & grim, Cozy, Horror,
  Comedy, Anime adventure, Visual novel, Game master, Slow-burn romance, Mystery & noir, Epic
  fantasy, Sci-fi, Action thriller, Short & snappy, Literary, and "Your own style"). Every universe
  starts with Classic storyteller, so you never have to write a narrator. "Your own notes" are added
  on top and win where they differ.
- **World & lore**: five boxes (Overview, Setting, Tone & themes, Rules & powers, Key lore &
  history) that are sent IN FULL with every reply. Saved memories are still added after them,
  picked by scene (section 12). **Fill in with AI** asks the model to write the empty boxes from
  the universe name, its description and saved memories; it only fills the form, so nothing is
  saved until you press Save narrator.
- **Opening & memory**: the default opening scene and the "use memories" switch.

| What | Where |
|---|---|
| The preset texts | `src/shared/narratorPresets.ts` (in code, so improving a preset improves every universe using it) |
| World & lore and preset in the prompt | `worldLoreSection` and `narrationStyleSection` in `src/main/chat/promptBuilder.ts` |
| Fill in with AI | `src/main/chat/worldLoreDraft.ts` (prompt + lenient reading), `ChatService.draftWorldLore` |

**Migration 11** adds `setting`, `tone`, `rules`, `lore` and `preset_id` to `narrator_profile`.
The old "World premise" stays in the `premise` column, which is now the Overview. Universes that
already had their own "How to narrate" text get preset `custom`, so they sound exactly as before.

**Writing style + Genre & mood (migration 27).** The Style tab used to be one list that mixed how
the story is written with what kind of story it is. It is now two pickers: a **writing style**
(`preset_id`, pick one: Classic, Visual novel, Game master, Short & snappy, Literary, Your own
style) and up to three **genres** (`genre_ids`, comma-separated, e.g. `romance,comedy`), so a
visual novel can be a slow-burn romance. Genre lines are one or two sentences each to keep the
prompt small. The full "How to narrate" text is built by `narrationStyleText` in
`src/shared/narratorPresets.ts`, which the Narrator page also shows under "What the narrator is
told". Migration 27 moves universes that had a genre-type preset to that genre on Classic.

## 20. Smarter memory search (finding memories by meaning)

Before, a memory only reached the narrator early if the scene used its exact name. Now the picker
also finds memories that **fit** the scene: "the old blade" brings up "Kurogane, a cursed katana".

### Two kinds of search, used together (`src/main/search/`)

- **Keyword search** (`keywordSearch.ts`) always runs. It reads the whole memory (description and
  notes, not just the name), cuts words to a rough root so "swords" matches "sword", skips common words,
  and ranks with **BM25**, the classic search-engine formula: rare shared words count more, long
  memories don't win just for being long.
- **Meaning search** turns each memory into an **embedding**: a list of 384 numbers (a "meaning
  fingerprint"). Texts about similar things get similar fingerprints even with no words in common.
  Each turn the newest 4 messages get fingerprints too, and every memory is scored by how close it is
  to any of them (the newest message counts a little more).
- `memorySearch.ts` combines both into a score from 0 to 1. A memory counts as fitting at 0.3 or more,
  and at most 12 are picked this way, so they never crowd out the rest. Meaning scores are relative:
  a memory has to stand out from the world's other memories, so a scene about nothing in particular
  ("Hello there") picks nothing.

### Where the fingerprints come from (Settings → Memory search)

- **Built-in (default):** bge-small-en-v1.5, a 34 MB model downloaded once from Hugging Face into
  `%APPDATA%\Worldkeeper\Models\`. It runs with ONNX Runtime's **WebAssembly** build
  (`onnxruntime-web`) and the `@huggingface/tokenizers` package, both plain JavaScript, so nothing is
  compiled for Windows (the same reason the app uses `node:sqlite`). It runs on the CPU, about 25 ms per
  text, and leaves the graphics card to KoboldCpp. The installer gets about 12 MB bigger: the
  WebAssembly file sits in `app.asar.unpacked` because it can't be loaded from inside the archive
  (see `electron-builder.yml`, which also leaves out the browser builds).
- **My AI server:** calls `/v1/embeddings` on the server from AI connection. KoboldCpp needs an
  embeddings model loaded next to the main model (`--embeddingsmodel`).
- **Keywords only.**

Names got a little smarter too: a character is also found by part of their name written with a capital
letter ("Mira" or "Vance" for Mira Vance), but not by titles like "Captain" or "Old".

If the model isn't downloaded yet, or the server refuses, keyword search is used and Settings says why.
A reply is never held up or broken by meaning search.

### Migration 12: `memory_vectors`

Fingerprints are saved in each universe's own database, so they are worked out once, not every reply.
The table is only a cache: `record_key` is `<kind>:<id>`, `model` says which model made it (fingerprints
of different models can't be compared), and `text_hash` notices when you edit a memory so it gets a new
fingerprint. Up to 48 missing fingerprints are made while a reply waits; the rest are made in the
background (after opening a universe, and after each reply). A fingerprint is never written if the
universe was closed or switched while it was being made.

### Seeing what the narrator used

On the newest narrator reply, the bookmark button opens **Memories the narrator used**: every memory sent
for that reply, grouped by why (whole world, named, connected, fits the scene with a bar for how well,
recent, also known). It is kept in memory only, until the app closes.

## Cursed Energy restyle (2026-12-05)

Cursed Energy is styled like an ink-and-parchment paper scroll.
It is now ink black with aged parchment: the story sits on paper panels with torn edges,
names sit on brush-stroke tags (black ink for the narrator, red for characters and for you),
your own messages are on a deep red panel on the right, each panel has a small red seal
stamp, portraits are square with a dark-and-red frame, and the sidebar is parchment with a
red brush stroke behind the open universe and the active page. Visual novel mode uses the
same paper box and tags.

How it is drawn, all in `styles/themes.css` (plus the VN part in `novel.css`), with no image files:
- The paper grain and stains are SVG noise (`feTurbulence`) written inline as `data:` URLs.
- Torn edges and brush strokes are `clip-path: polygon(...)` shapes kept in variables
  (`--torn`, `--torn-2`, `--brush`). They were generated once with small random wobbles.
- The paper is painted on a `::before` layer behind the text, so the torn-edge cut doesn't
  also cut off the name tag that overlaps the top of the paper.
- The dark edge and shadow use `filter: drop-shadow` on the wrapper, because `clip-path`
  cuts off normal box shadows.
- The sidebar swaps its own text colour variables to dark ink, since it is light.

### Cursed Energy Dark (2026-12-07)

A dark version exists too. Picking it puts `data-theme="cursed"` **and** `data-shade="dark"`
on `<html>` (see `theme.ts`), so every Cursed Energy rule above still applies, and
`styles/cursed-dark.css` only changes the paper: charred ink-dark paper with a pale grain
instead of parchment, light text (the `--ink` colours become light), warm gold for speech,
a dark sidebar, a faint warm rim so the torn edges show on black, seal stamps painted
normally (the "multiply" blend used on parchment would hide them on dark paper), and a thin
red line under the black narrator tags so they stand out. Your messages keep the red panel.
Because its selectors carry the extra `[data-shade='dark']`, they win over the normal ones.

### Sakura Academy and Pastel Circus (2026-12-08)

The first two light themes. Each lives in its own file (`styles/sakura.css`,
`styles/circus.css`) with everything for that theme, visual novel mode included, so nothing
in `themes.css` or `novel.css` changes. `styles/light-themes.css` holds what both need
because other stylesheets have colours made for dark pages: memory kind labels, the
per-character name colours (`--hue`), silhouettes and `color-scheme: light`.

- Sakura Academy: blush pink and sky blue on warm white, Rounded M+ font, white text boxes
  with a dotted inner line and pastel name tabs (sky blue for the narrator, the character's
  own hue for characters, pink for you), your lines on ruled notebook paper, petals and a
  blossoming branch drawn as inline SVG, a blossom as the "go on" marker in VN mode.
- Pastel Circus (original drawing only): tent stripes and a
  scalloped valance on the title bar and the top of the VN stage, harlequin diamonds behind
  pages, a striped tent pole down the menu, ribbon name tags with a gold star badge,
  scalloped boxes (a frill of half circles drawn with a CSS mask on `::before`, the cream
  inside on `::after`), gold-framed portraits, hanging stars and bows. Playfair Display for
  titles, Fredoka for the menu and buttons.
- Fonts are bundled woff2 files under the SIL Open Font License (licence files beside them).
- The VN valance sits on `.vn::after`, because `.vn-stage::after` already darkens scene pictures.


## 20. The update button

Settings → Updates lets the app update itself. Because the GitHub repository is private, the
app can't download a ready-made installer without a secret key, so it builds the update on
your own computer instead, using the tools you already build with.

- **Which version am I?** When the app is built, `electron.vite.config.mts` bakes three facts into
  the main process: the git commit it was built from, the build time, and the folder it was built in
  (`__BUILD_COMMIT__`, `__BUILD_TIME__`, `__BUILD_SOURCE__`, declared in `src/main/buildInfo.d.ts`).
  The folder becomes the default "code folder"; Change folder picks another, remembered in
  `updater.json` in the data folder.
- **Check for updates** runs `git fetch origin main` in the code folder and lists the commits between
  the built commit and `origin/main` (`git log --no-merges`).
- **Update now** (`src/main/updates/updater.ts`) runs four steps, sending progress to the screen as
  `update:event` messages: (1) `git fetch`, then if any files were changed by hand they're saved with
  `git stash push --include-untracked`, then `git checkout -B main origin/main` and `git reset --hard`;
  (2) `npm install`; (3) `npm run package:win`; (4) start `dist\Worldkeeper Setup <version>.exe /S --updated --force-run`
  and quit. `/S` installs quietly over the old copy and `--force-run` reopens the app afterwards.
  When running with `npm run dev` it stops after step 3.
- Programs run through `commandRunner.ts`, which uses cmd.exe on Windows (so `npm.cmd` is found) and
  can stop a running step (Stop button, `taskkill /T`).
- **Your data is safe:** no step reads or writes `%APPDATA%\Worldkeeper` (the code folder may not be
  inside it), and the installer doesn't delete app data.
- Tests (`tests/updater.test.ts`) use real git with a pretend GitHub and a pretend npm.

## 21. NovelAI pictures (portraits and expression packs)

Worldkeeper can make pictures with **your own NovelAI account**. Every picture is
made by NovelAI and uses your plan: on Opus, one picture of about one megapixel
(832 × 1216, 1024 × 1024, 1216 × 832) with at most 28 steps is free; bigger
pictures, more steps or a character reference cost Anlas.

**Your token.** Settings → NovelAI pictures takes your persistent API token
(novelai.net → Account Settings → Get Persistent API Token, it starts with `pst-`).
It is encrypted with Windows' own protection (`safeStorage`, like the AI key) and
only the main process can read it. The UI only learns *whether* a token is saved.

**Where to find it.** Every pictures window (World memory character cards and
personas) has two buttons above the pictures:

- **Generate a picture**: the prompt starts from the character's description.
  *Write tags with AI* asks your chat AI (e.g. Gemma in KoboldCpp) to turn the
  description into Danbooru-style tags; you can edit them. Style and quality tags
  and the negative prompt come from Settings. New pictures go into the gallery, and
  the first one can become the portrait.
- **Expression pack**: start from a NovelAI PNG (drop it in, or pick one already in
  the gallery; the wand button on a picture does the same). NovelAI saves every
  setting inside its PNGs, so Worldkeeper reads the prompt, seed, size, steps,
  sampler and model, removes face tags (smile, blush, …), adds each expression's
  tags, and makes the picture again with the **same seed**. Each result is saved
  tagged with its expression, so the expression system
  (`shared/expressions.ts`) uses it straight away.

Before a pack runs, the window says how many pictures it will make, with which
model and size, and whether they should be free on Opus. Pictures are made one at a
time with a short pause, and Stop works between pictures.

**Keep the face closer** sends the source picture as a NovelAI *Precise Reference*
(`director_reference_*` fields). The UI fits it to the canvas NovelAI wants first
(V5: about one megapixel, cropped to fill; V4.5: 1024 × 1536, 1536 × 1024 or
1472 × 1472 with black bars), which also drops NovelAI's hidden settings. It costs
5 Anlas per picture, so it starts switched off.

**Files.**

| File | What it does |
| --- | --- |
| `shared/novelai.ts` | Models, sizes, default tags, expression tags, face-tag removal, cost rule, reference canvas sizes |
| `main/novelai/pngMeta.ts` | Reads NovelAI settings from a PNG: text chunks (`Comment` JSON), or the "stealth" copy hidden in the alpha channel's lowest bit |
| `main/novelai/novelaiClient.ts` | Builds the request, calls `image.novelai.net/ai/generate-image`, unpacks the ZIP answer, reads plan and Anlas |
| `main/novelai/novelaiService.ts` | Token, tag writing with the chat AI, saving results to galleries |
| `renderer/components/NovelAiDialog.tsx` | The Generate / Expression pack window |
| `renderer/components/NovelAiSettingsPanel.tsx` | Settings → NovelAI pictures |

NovelAI's API asks that generation is started by a person, so nothing is ever made
automatically: only the Generate and Make buttons start pictures.

## 22. Scene backgrounds (visual novel mode)

Places in World memory can have wide background pictures, shown behind the
characters in visual novel mode.

- **Where they live.** Migration 13 adds a `backgrounds` table (one row per
  picture, each belonging to one location), `locations.background_id` (the place's
  main background) and `conversations.background_pin` (a chat's own choice). Files
  sit in the universe's `images` folder beside the character pictures and are
  served by the same `wk-image://world/<universe>/<id>` address
  (`src/main/images/backgrounds.ts`). Deleting moves a background to *Deleted* in
  its window; only *Delete forever* removes the file.
- **Adding them.** Every location card in World memory has a picture button that
  opens `BackgroundsDialog.tsx`: add your own pictures, or *Generate a background*
  with NovelAI. The prompt starts from the place's description ("Write tags with
  AI" asks your chat AI for scenery tags), and the default tags ask for no people.
  The default size is 1344 × 768: about 16:9 and under one megapixel, so it is free
  on Opus at 28 steps or fewer. *Large wide* (1600 × 896) always costs Anlas.
- **Picking one.** `src/shared/sceneBackground.ts` goes back from the page on
  screen to the latest page that names a place with a background (whole words,
  ignoring capitals, accents and a leading "the"; the place named last on a page
  wins). That background stays until another place is named. The picture button in
  the text box opens a picker: *Follow the story*, *No background*, or any
  background, which is then kept for that chat.

## 23. Story threads (loose ends the narrator remembers)

A story thread is something the story has set up and should come back to later: a
**mystery** ("Who sent the black letter?"), a **promise**, a **goal**, a **threat**, a
**secret** or a **rumour**. Long campaigns feel planned when the narrator keeps these
alive and pays them off, instead of forgetting them once they scroll out of the chat.

Threads are the ninth kind of memory (`MemoryKind` `'thread'`), so they use the same
machinery as everything else: suggestions, Memory review, the world editor, History,
Remove/Restore and source links.

### Where they live

- **Migration 14** adds the `story_threads` table: `title`, `thread_type`,
  `description`, `involves` (JSON list of names), `status` (`open` or `resolved`),
  `resolution`, `resolved_at`, `conversation_id` (the chat it started in) and the usual
  `archived_at`. Threads are changed in place; `record_history` keeps every old copy.
- `src/shared/memoryFields.ts`: the fields, `THREAD_TYPES`, and `threadStatus()`, which
  turns words like "solved" or "kept" into `resolved`.
- `MemoryRepository.apply()` case `'thread'`, `findThread()` (titles match ignoring
  capitals, a leading "the" and end punctuation, so "who sent the black letter" finds
  "Who sent the black letter?"), and `openThreadTitles()`.
- `src/main/chat/storyThreads.ts`: what the narrator is told.
- World memory → **Story threads** tab (also in the sidebar), with Open / Resolved / All
  filters and Resolve / Reopen buttons.

### Where threads come from

- **Find memories** now also asks for threads. The scan is given the list of open
  threads, and when one is answered, kept, broken or defeated, the AI lists it again
  with the same title, `"status":"resolved"` and how it ended. That suggestion shows as
  "resolves …" in Memory review, with a warning saying what approving will do.
  Nothing changes until you approve it.
- You can add, edit, resolve and reopen threads yourself. Resolve asks how it ended
  (optional). Resolving and reopening are ordinary edits, so History shows each step
  and "Use this version" can bring back any of them.

### What the narrator gets

Ordinary memories are picked by the scene and can be left out when the context is full.
Open threads are not: they get their own section, **Open story threads**, on every reply
(up to 12, using at most a sixth of the free room, set aside before the other memories).
Each line can carry a hint:

- *someone involved is here*: a name it involves appears in the last 8 messages;
- *quiet for a while, a good one to bring back*: the story has more than 8 messages and
  none of the recent ones use the words of its title.

Threads in the scene go first, then quiet ones. The narrator is told to weave one back
in when it fits naturally, never more than one per reply, not to resolve threads unless
the story has earned it, and never to list them. **Resolved** threads leave that section
and are picked like other memories (as "[Resolved thread] … Resolved: …"), so the
narrator stays consistent with how they ended. The chat's "Memories the narrator used"
window lists the open threads it was given.

| Rule | How |
| --- | --- |
| AI changes need your approval | The AI only writes suggestions; resolving through a scan is a suggestion too. |
| History is never overwritten | Every add, edit, resolve and reopen writes `record_history`; details from later suggestions are added to the old ones, not swapped in. |
| Every memory has a source | Approved threads link to the quoted message; ones you add say "Added by you". |
## 24. Bonds (the relationship tracker)

A bond is how one character feels about **you** (whoever you play) in **one chat**.
Bonds belong to a chat, not to the whole universe, because each story can go its own
way: Mira can come to trust you in one chat and despise you in another. (Bonds are
kept per chat, not per persona.)

### What a bond holds (`src/shared/bonds.ts`)

- Three scores from -10 to +10: **Trust**, **Affection** and **Respect**. 0 is neutral.
- A short **feeling** line in words, e.g. "grateful but wary".
- A **history**: every change, with how much each score moved, why, and the chat
  message it came from.

### Migration 15: `bonds`

Bonds work like world state: nothing is overwritten. Each change adds a new row with
the new scores, the change (`trust_change`, ...) and `why`; the old row's
`superseded_by_id` points at the new one. The row with no `superseded_by_id` is the
current bond, and a unique index allows only one per character per chat. Triggers
refuse rewriting a row, and refuse deleting one unless the app's delete flag is on
(see migration 3).

### How a bond changes

1. **Find memories** (or auto-scan) can suggest a `bond` fact: who, a change of -3..+3
   per score, the new feeling and why, with a quote like every other fact. The scan
   is told the chat's current bonds, so it only suggests *changes*.
2. The suggestion waits in **Memory review** like any other. It shows the current
   scores, and you can edit the numbers before approving.
3. Approving (`MemoryRepository.apply` → `BondRepository.addStep`) saves a new step in
   the chat the suggestion came from, with its source link and a `record_history` copy.
   A change is capped at ±5, and scores stay within -10..+10.
4. You can also **Adjust** a bond yourself in the chat's **Bonds** window, or start
   one with "Add a bond with…". That is your approval, so it is saved at once, marked
   "by you".

Suggestions about your own feelings are dropped (like suggesting you as a new character).

### The narrator

Before every narrator reply, the chat's bonds go into the prompt, in words and numbers
("Mira: distrusts them (trust -5), likes them (affection +3)…"), right after your own
description. Words because small models follow "distrusts" more reliably than "-5".
Up to 20 bonds are sent, the most recently changed first.

### Deleting

A message that a bond change came from cannot be deleted on its own, like any memory's
source. Deleting the whole chat forever takes its bonds with it (they belong to that
chat); approved bond suggestions stay in the review history without a link back.

## 25. CGs and the CG gallery (visual novel mode)

A CG is a big picture of one moment in the story, like the special illustrations in
a visual novel. You make one from a chat in visual novel mode, it covers the stage
until you dismiss it, and every CG you keep goes into the universe's CG gallery.

### Making one (`components/CgDialog.tsx`)

1. The clapperboard button in the text box opens the CG window. "What's happening" is
   plain words (kept in the gallery); "Picture prompt" is the NovelAI tags.
2. **Ask the AI** sends your chat AI (e.g. Gemma) the last 8 messages, the World memory
   descriptions of up to 5 characters named in them, and who you play
   (`main/novelai/cgPrompt.ts`). It answers `DESCRIPTION: ...` and `TAGS: ...`. If you
   already wrote what is happening, your words are kept and only tags are written.
3. **Generate** asks NovelAI for the picture (default 1216 × 832, free on Opus). The
   picture comes back to the window but is **not saved yet**.
4. **Use this CG** saves it; **Try again** makes another; **Back to the prompt** lets
   you change the prompt. Pictures you don't keep are never written to disk.

### Migration 16: `cgs`

One row per kept CG: description, prompt, size, seed, and the chat and message it was
made from. The file sits in `Universes\<id>\images\` like portraits and backgrounds,
served at `wk-image://world/<universe>/<id>`. `conversations.shown_cg_id` is the CG a
chat shows right now, so it is still up when you come back to the chat, until you press
**Dismiss CG**.

A CG is a memory of the universe, not of one chat: deleting a chat forever keeps its
CGs in the gallery and only clears the link. Deleting a CG moves it to Recently deleted
(restore or delete forever, which removes the file), and a chat showing it stops.

### The gallery (`components/CgGallery.tsx`)

The "CG gallery" page in the menu, and the same gallery in a window from the chat.
Newest first, searchable, click for a big view where you can step with ← and →, edit
what happened, delete, or (from a chat) "Show in this chat" to put an older CG back up.

## 26. Story checkpoints and routes

Rerolling or deleting replies only rewinds the **chat**. Everything the world learned in
that stretch (approved memories, timeline events, story threads, bonds) would stay. A
checkpoint saves the world together with the chat, so you can go back to both at once.

### Using it

The **Checkpoints** button in the chat header opens a window with:

- **Save checkpoint**: saves the world as it is now, at the message on screen. Naming it
  is optional ("Before the festival"). Every new chat also gets a **Story start**.
- **Rewind here**: the chat goes back to that message and the world goes back to how it
  was. A list of what will change is shown first.
- **New route from here**: starts a separate "what if" path (a route) from a
  checkpoint. Each route keeps its own world. **Switch to this route** flips between
  them, exactly as you left each one.
- The small ✕ removes a checkpoint from the list; **Show removed** brings it back.

### Going back never destroys anything

`main/checkpoints/checkpointRepository.ts` compares the world now with the saved copy:

| What changed since the checkpoint | What a rewind does |
| --- | --- |
| A memory was added | Moved to the **Removed** tab (`archived_at`), not deleted |
| A memory was edited | Its old wording is put back in place, with a before/after copy in `record_history` |
| A memory was removed | Brought back from Removed |
| A world fact changed | A **new** `world_state` row with the old value is added on top (history kept) |
| A bond changed | A **new** bond step with the old scores ("Rewound to the checkpoint …") |
| A bond did not exist yet | Hidden (`bonds.archived_at`); it starts again from zero if it comes back |

Before every rewind an automatic **Before rewinding** checkpoint is saved, and leaving a
route saves a **Where you left …** checkpoint on it, so every jump can be undone. If the
newest checkpoint already holds exactly this world, it is reused instead of saving a copy.

The later messages are not touched either: the chat simply shows an earlier message
(`conversations.active_leaf_id`), and anything you write next becomes a new branch,
like a reroll. The old replies are still there behind the ‹ › arrows.

Left alone on purpose: your personas (yours, not the story's), old character-chat cards,
pictures (portraits, scene backgrounds and the CG gallery are keepsakes), the narrator
settings, and Memory review suggestions. Memories belong to the whole universe, so a
rewind also rewinds memories that came from other chats in it; bonds belong to one chat
and only that chat's bonds change.

### Migration 17: `checkpoints`, `story_routes`

- `checkpoints.snapshot` is a gzip-packed JSON copy of every memory table (characters,
  places, groups, lore, story threads, events, relationships, knowledge), the current
  world facts, this chat's bonds, and the chat's visible branch (`message_path`). If the
  saved message is deleted later, the rewind goes to the nearest earlier message that
  still exists. A trigger refuses any change except `hidden_at`.
- `story_routes`: one row per route, with the checkpoint it branched from.
  `conversations.route_id` is the route the chat is on; a chat's first route, "Main
  route", is made the first time it is needed.
- Checkpoints and routes are deleted only when their chat is deleted forever.
- Saving and rewinding wait while a reply is being written.

## 27. Delete forever (clearing the Removed tab) and the overview totals

**Delete forever.** Remove only hides a memory (`archived_at`). In the World memory **Removed** tab,
each card has a Delete forever button, and the bar above the list has **Delete all N forever** (it acts on
what is shown, so the "From" picker and search narrow it down). A confirm dialog gives the count first.
The code is `src/main/memory/deleteForever.ts`; it runs in one transaction with `meta.allow_delete` on.

- Only removed memories can be deleted forever.
- Always kept, with the reason shown afterwards: characters with pictures (any `images` row, even in
  Recently deleted pictures) and places with scene backgrounds, because pictures can cost NovelAI Anlas;
  personas; characters a chat still uses (old character chats, messages, bonds); memories another memory
  names as its source. A removed character's pictures can be opened from the Removed tab to delete them.
- Deleting a character, place or group also deletes its relationships, its character knowledge and world
  state about it (the normal view already hides those once it is removed). Events stay, without it as a
  participant or location. What others know about it stays as a plain fact (history entry by "system").
- Older versions of a deleted fact go too. Its `source_refs`, `memory_vectors` rows and waiting update
  suggestions (marked superseded) are cleaned up. `record_history` is untouched and stays permanent.
- Migration 18 (`018_delete_forever.ts`) changes the events and world_state no-delete triggers so a delete
  passes only while `allow_delete` is on, like messages and chats (migration 3).

**Overview totals.** The World database box on the Overview counts only what is in use, the same rows
World memory and the chats list show: not removed memories, not facts about someone removed, not older
versions of edited facts, not deleted chats. "Waiting for review" counts pending suggestions only. See
`ACTIVE_WHERE` in `src/main/universes/universeManager.ts`.

## 28. Backups

Code: `src/main/backups/backupService.ts` (all the logic), `backupIpc.ts`, `components/BackupsPanel.tsx`
(Settings → Backups) and the Backups box on the universe overview. Settings live in `backups.json`.

**What is saved.** Each backup is a folder `<backup folder>\<universe id>\<date time>\` holding `backup.json`,
`universe.json`, `world.db` and `images\`. Your personas get their own backups in `<backup folder>\library\`
(`personas.json` and `Images\`). Every folder is complete by itself. The database copy is made with
`VACUUM INTO`, which reads one consistent snapshot even while the universe is open.

**Saving space.** Pictures never change once saved, so a picture that the previous backup already holds is
*hard linked*: Windows keeps one copy of the file that both folders share. Deleting either folder leaves the
other one whole. Drives that can't hard link (FAT USB sticks) simply get copies.

**When.** Automatic backups (on by default) are made when a universe is opened and has none yet, every 15
minutes while it is open, when it is closed or another one is opened, when you quit (quitting waits up to 20
seconds), and a "Before delete" one just before a universe is deleted. An automatic backup is skipped when
nothing changed: a fingerprint of the database copy, the name and the list of pictures is compared with the
newest backup. Only the newest 10 automatic backups per universe are kept; "Made by you", "Before restore"
and "Before delete" ones stay until you delete them (deleting sends them to the Recycle Bin).

**Restoring.** First the backup is checked: the database must pass `PRAGMA quick_check`, be stamped with the
same universe id, and not come from a newer Worldkeeper. Then a "Before restore" backup of the current state
is made, the universe is closed, and the database file is swapped (the old `-wal`/`-shm` files are removed,
because they belong to the old database). Pictures from the backup are copied back; pictures made since are
never deleted. A deleted universe comes back in the Library. "Restore as a copy" makes a new universe with its
own id instead, leaving the current one alone.

## 29. Chat tools: Continue, Impersonate, shortcuts, search, bookmarks, Prompt preview

Small tools that make long stories nicer to play. All of them work in the normal chat view and in visual
novel mode.

**Continue and Impersonate** (`ChatService.continueReply` / `impersonate`). Both build the normal prompt
and add one out-of-character note as the last user turn (`withInstruction` in `promptBuilder.ts`). If the
chat already ends with your message, the note joins it, because chat templates such as Gemma's refuse two
user turns in a row.
- Continue asks the AI to carry on from where its newest reply stopped. The old text plus the new text is
  saved as a **new version** beside the old reply (`generation_meta.continued`, `revision_of_id`), so
  nothing is overwritten and the ‹ › arrows go back to the shorter one. A reply cut off mid-sentence is
  finished in the same line; otherwise the new text starts a new paragraph, with `(Narrator)` added if it
  would otherwise be read as the last character's words (`joinContinuation`).
- Impersonate writes your next message into the message box, building on what you had typed. Nothing is
  saved or sent until you press Send. Labels like `(Alex)` or `Alex:` are taken off (`cleanImpersonation`).

**Keyboard shortcuts** live in `ChatView` (Alt and Ctrl keys) and `NovelView` (plain keys for paging, which
now ignores Alt/Ctrl so the two never clash). The list is in `ShortcutsDialog.tsx` (press ? or Ctrl+/).
Ctrl+R is avoided on purpose: Electron's menu uses it to reload the window.

**Search** (`src/shared/chatSearch.ts`) looks through the messages of the story on screen, every word in
any order, newest first. **Bookmarks** (migration 19, `src/main/bookmarks/bookmarkRepository.ts`) point at
one message each and go away with it (ON DELETE CASCADE). A bookmark on another version of the story
switches to that version when you open it. Both are in one panel (`ChatFinder.tsx`, Ctrl+F / Ctrl+B).

**Token meter and Prompt preview.** The Context chip's tooltip gives the estimated tokens, and the message
box shows the size of what you type. Prompt preview (`ChatService.previewPrompt`) shows exactly what the
narrator reads next, including your unsent message, with a bar of each part of the instructions
(`BuiltPrompt.parts`), the chat messages, free room and the room kept for the reply. When the server is
KoboldCpp, `ai/tokenCount.ts` asks its `/api/extra/tokencount` for the real count; other servers simply
show the estimate.

## 30. Overnight extras: comforts, director's note, reply style, choices, recaps, quick-look, story book, Ctrl+K

Eight smaller features built together on 2026-12-08. Most need no database change; migration 20 adds two
columns to `conversations` (`director_note`, `recap`).

**Little comforts** (`src/main/comfort/`). The window remembers its size, position, maximised state and zoom
in `windowState.json` next to `settings.json` (a position on a screen that was unplugged is ignored).
Ctrl + / Ctrl − / Ctrl 0 zoom the whole app; they are caught in the main process (`before-input-event`) so
they replace Electron's own zoom keys and the zoom is remembered. When a reply finishes while you are in
another window, `ChatView` tells the main process (`app:reply-finished`), which blinks the taskbar button
(`flashFrame`) or also shows a quiet Windows notification (Settings → Interface). Your unsent message is
kept per chat in the renderer's `localStorage`, so it survives switching chats and restarting.

**Director's note** (`ChatRepository.setDirectorNote`, `withDirectorNote` in `promptBuilder.ts`). A steering
note per chat, added at the very end of every prompt as an out-of-character line joined to your newest
message (never two user turns in a row). Its room is set aside before the chat history is fitted, and it
shows as its own part in Prompt preview. It is never saved into the story.

**Reply style** (`src/shared/samplers.ts`). Presets for the sampler dials: Server defaults (send only the
temperature, as before), Balanced, Creative, Focused, Custom. KoboldCpp gets `min_p`, `top_p`, `top_k`,
`rep_pen`, `rep_pen_range` and DRY; other OpenAI-compatible servers only get `top_p`, so nothing unknown is
sent. Only story replies use them; helper jobs keep their own settings. **The guard** sends stop sequences
like `\n(Alex)` and, after the reply, cuts any block the AI wrote for your character (`cutUserLines`). If
cutting would leave nothing, the reply is kept. Impersonate is not guarded (it writes your lines on purpose).
An optional setting cuts an unfinished last sentence when a reply ran out of room.

**VN choices** (`src/main/chat/choices.ts`, `ChoicesPanel.tsx`). "What could I do?" (Alt+O) asks the AI, with
the normal story prompt plus one instruction, for four different next moves, read from a numbered list.
They show as visual-novel choice buttons over the stage (or above the message box in the chat view).
Clicking puts one in the box; Shift+click or Shift+number sends it. Nothing is saved.

**Previously on…** (`src/main/chat/recap.ts`, `RecapCard.tsx`). When a chat opens and its newest message is
more than 6 hours old, a "Welcome back" strip offers a recap. The AI writes 3 to 5 sentences from the story
prompt; the recap is saved as JSON in `conversations.recap` with the message it was written up to, so it is
shown again without asking the AI until the story moves on. It is never part of the story or the prompt.
Also Alt+P or the ⋯ menu.

**Character quick-look** (`src/main/chat/quickLook.ts`, `QuickLook.tsx`). Clicking a speaker's name (chat
view) or the name plate (visual novel) finds the character with the same rules as portraits
(`matchCharacter`) and shows their portrait, other names, summary and, if the bond tracker has one, their
bond with you in this chat. Read-only.

**Story book export** (`src/main/export/`). The ⋯ menu's "Export as a story book" saves the story on screen
as one self-contained HTML file (portraits and CGs inside it as data URLs) styled like a book, or as plain
text. Named bookmarks become chapter titles and CGs follow the message they were made for. All chat text is
escaped. The HTML opens in your browser; printing it makes a PDF.

**Ctrl+K "Jump to"** (`CommandPalette.tsx`, `src/shared/paletteMatch.ts`). Type to go to any screen, chat or
other universe, or switch theme. Also "Jump to…" at the bottom of the main menu.

## 31. Batch two: VN Auto, versions picker, reply length, weather, session dividers, spellcheck, read aloud

**VN Auto and skip** (`src/shared/novelPlayback.ts`, `NovelView.tsx`). Settings → Interface has a Text speed
(typewriter, 10 = instant) and an Auto speed. The ▶ button or A turns pages by itself, waiting longer on longer
pages, and stops at the newest page or when anything covers the box. Holding Ctrl races through pages.

**Versions picker** (`VersionsDialog.tsx`, `ChatRepository.listVersions`). Alt+V or the grid button next to
‹ 1/3 › shows every version of a reply side by side; "Use this version" switches branch (nothing is deleted).

**Reply length** (`src/shared/replyLength.ts`, migration 021 adds `conversations.reply_length`). Short / Normal /
Long per chat, one click in the message box. Normal changes nothing. Short and Long add an out-of-character line to
the last user turn (like the director's note, so Gemma never sees two user turns in a row) and give the reply less
or more room (Long is capped at half the context). Helper jobs (Impersonate, ideas, recaps) leave it out. It shows
in Prompt preview as its own part.

**Weather and mood** (`src/shared/weather.ts`, `WeatherLayer.tsx`). Rain, snow, petals, embers and fog drawn on a
canvas over the scene. "Follow the story" reads the newest page that mentions weather (up to the page on screen),
and an ending ("the rain stopped") clears it. The cloud button pins one per chat; the pin is a display choice kept
in this computer's local storage, not in the world. Settings can turn effects off; Windows' reduced-motion setting
makes them still.

**Session dividers** (`src/shared/sessions.ts`). A dated line ("Tuesday 8 December, evening · 2 days later") at the
start of a chat and wherever three hours or more passed between messages, in the chat and in the VN backlog.

**Spellcheck** (`src/main/comfort/contextMenu.ts`). Electron uses Windows' own spellchecker. Right-click a word for
suggestions or "Add to dictionary", plus Cut / Copy / Paste / Select all. The menu is built from plain data first
(`menuSpec`) so it is tested without Electron. Settings → Typing and reading aloud can turn it off.

**Read aloud** (`src/renderer/src/speech.ts`, `src/shared/speech.ts`). The speaker button on a message or VN page,
or select text → right-click → Read aloud. Uses the Windows voices through the browser's speech engine, so nothing
leaves the PC. Labels and expression tags are dropped and a speaker is named when it changes. Voice and speed are
in Settings; "read each page aloud" makes VN mode read pages as they appear, and Auto waits for the voice. Esc stops.

## 32. Story extras: "Meanwhile..." interludes, character diaries, the relationship web

All three are story-style: no stats, and nothing the AI writes changes World memory without you.

**"Meanwhile..." interludes** (`src/main/chat/interludes.ts`, `ChatService.writeInterlude`, `InterludeDialog.tsx`).
The Meanwhile… button beside the message box (Alt+M, also in the ⋯ menu and the VN tool row) asks what the scene
should be about; empty means the narrator picks. The story prompt gets an out-of-character line asking for a short
scene somewhere else that the player is not in, starting with a "Meanwhile: place, time" line. That line becomes
the title and the rest is saved as a **normal narrator message** after the newest reply, marked
`generation_meta.interlude = { title, focus }`. No new table: being a message means edit, delete, bookmarks and
versions all just work; the reroll button writes another interlude about the same thing. It is only offered after
a narrator reply, so the story is never left waiting for one.

When the story is sent to the AI later, the interlude gets a note in front ("Meanwhile, elsewhere… Alex did not
see it and does not know…"), and it is **joined to the narrator reply before it** (`joinNarratorTurns`), because
Gemma's chat template refuses two AI turns in a row. Find memories and the Story so far summary see the same note,
so facts from it are not taken as things you witnessed. The chat shows it as a dashed card with a "Meanwhile…" tag;
VN mode greys the background, adds a vignette and a "Meanwhile…" card, and the scene background goes back to your
own place once the interlude is over (its place names only count while it is on screen).

**Character diaries** (`src/main/chat/diaries.ts`, `src/main/diaries/diaryRepository.ts`, migration 022,
`DiaryDialog.tsx`). ⋯ → Character diaries (Alt+D), or the diary button on a character's quick-look card. Pick a
character and press Write: the AI gets the story prompt plus an instruction to write that character's private,
first-person journal entry, with their summary, their bond with you in this chat, up to 8 things they believe
(character knowledge) and the start of their last entry (so it moves on). Entries are saved per chat in
`diary_entries` (deleted with the chat or the character via ON DELETE CASCADE) and can be deleted one by one.
They are **private**: never part of the story, never read by the narrator. Stop throws a half-written entry away.
Characters in the story (bond, mention, or an entry already) are listed first; personas never keep diaries.

**Relationship web** (`src/main/memory/relationshipWeb.ts`, `src/shared/relationshipWeb.ts`,
`RelationshipWebScreen.tsx`). A page in the sidebar under Timeline. Dots are characters (plus factions that have a
link; "Everyone" also shows characters with none), lines are relationship memories. The mood of a line (love,
family, friends, allies & work, rivals & tension, enemies, other) is read from its words by `moodOf`, checking
strong feelings before family so "sworn enemy and brother" counts as enemy. "Your bonds from" adds a dashed line
from each bonded character to you (your persona's dot, or a ★ dot) in the chosen chat, coloured by `bondMood`.
The layout is a small spring simulation (`layoutWeb`): links pull, dots push apart, seeded from the ids so the same
world always looks the same. Click a dot to light up its links and list them on the right; drag dots, drag the
background to pan, scroll to zoom, the corner button fits everything. Read-only: edit relationships in World memory.

## 33. World map, world calendar and the rumour board

Three story-style features that live in the world and reach the story through the narrator. Migration 023 adds
their tables. The code is in `src/main/world/` (with its own IPC file, `worldIpc.ts`, and `src/preload/worldApi.ts`),
`src/shared/calendar.ts`, and the screens `MapScreen.tsx`, `CalendarScreen.tsx`, `RumoursScreen.tsx` plus
`components/ClockChip.tsx` and `components/AddMapDialog.tsx`. Styles: `styles/world.css`.

**Maps** (`mapRepository.ts`). A map is a picture (uploaded, or drawn by NovelAI through the same call CGs use) kept
in the universe's `images` folder and served at `wk-image://world/`. Pins put World memory places on it, stored as
fractions of the picture (0..1) so zooming never moves them. A map can say which place it shows (`maps.location_id`):
that place's pin on another map then opens it, which is how maps nest (Japan → Tokyo → Shibuya). "Where the story
is" uses the same rule as VN backgrounds (`lastPlaceNamed`): the place the chat named last; if it has no pin on the
map, the nearest bigger place (`parent_location_id`) that does glows instead. Deleting a map sends its picture to
the Recycle Bin. Deleting a place forever takes its pins off.

**Calendar and chat clocks** (`clockRepository.ts`, `shared/calendar.ts`). A date is one whole number, the day
number: day 0 is 1 January 1970 in the real calendar, or the first day of year 0 in a made-up one (your months,
days per month, seasons and weekdays). The calendar itself is one JSON row (it is settings, not story). Each chat
has a clock in `chat_clock`: like bonds, a move never changes a row, it adds one, so the newest row is "now" and
the rest is the history. Time moves three ways: Find memories suggests a `time` memory ("+1 day, morning") that
you approve in Memory review (only asked for once a calendar is set up); the clock button in the chat header
(Later today, Next morning, Skip days, Set the date); and a checkpoint rewind, which adds a step back. A time
earlier in the day than now with no days passed means the next day. The narrator gets a "Date & time" part: the
date, season, a line on keeping light and activity true to the time, today's festival and those in the next 14
days. **Dating events**: each clock step remembers when the chat's newest message was written (`message_at`);
an event saved from a chat is dated by the clock step at its source message, worked out when the Calendar page is
shown, so approving in any order still gives the right day. In VN mode the background gets a colour for dawn,
evening and night, and a place's background whose note says "night", "dusk" and so on is picked at that time
(`timedBackground` in `shared/sceneBackground.ts`).

**Rumours** (`rumourRepository.ts`, `rumourPrompt.ts`). "Listen for rumours" sends the newest messages (up to 24)
with a creative prompt asking for gossip and news reacting to them. Each must still name the message it reacts to
and quote it, and goes through the same fact reader as Find memories, as a `rumour` suggestion: kept or thrown
away on the Rumours page (or in Memory review). A kept rumour belongs to its chat; ones you add for "Every chat"
have no chat. Truth (true, exaggerated, false, unknown) is told only to the narrator. The narrator's "Rumours" part
holds up to 8 active ones, newest first, with a note that characters may bring them up but do not know the truth.
Fading a rumour stops it reaching the narrator; only faded ones can be deleted forever.

**Chat-owned memories.** `bond`, `time` and `rumour` (`CHAT_KINDS`) belong to one chat: deleting the chat forever
deletes them too, and their links don't block that. Checkpoints save the chat's clock and rumours; older checkpoints
without them leave both alone.

### Portraits as references (Precise Reference)

The CG window can send the portraits of the characters in the scene to NovelAI as
Precise References (off by default, +5 Anlas per portrait per picture). Switching it on
ticks everyone named in the newest messages who has a portrait, plus your persona; you
can untick or add others, up to 4. The renderer reads each portrait (novelaiReadImage),
fits it to NovelAI's canvas (prepareReference) and sends them as `reference` +
`extraReferences`; `buildRequest` turns them into the `director_reference_*` lists, one
entry per picture. NovelAI blends several character references, so the window warns
when more than one is ticked. Vibe Transfer can't be combined with Precise Reference.

## 34. Chapters, recaps per chapter, and exporting as PDF or ebook

Built on two things that already existed (section 30): the "Previously on…" recap and the story book export.

**Chapter breaks** (migration 24, `chapters` table, `src/main/chapters/`, `src/shared/chapters.ts`). A break is
the **last message of a chapter**: you end a chapter after it has happened, which is when you know what to call
it. Everything after the break belongs to the next chapter, so the newest chapter is simply the one that has not
ended yet. A break has a title and a summary, both optional. Like bookmarks, a break belongs to one message: it
disappears with that message (ON DELETE CASCADE) and only counts on the version of the story that has it.
`chaptersOf()` turns the breaks on screen into the chapter list; the app window and the main process both use it.

Where you see them: a Chapters tab in the search/bookmarks panel (header icon, Ctrl+J) with "End Chapter N
here…", each chapter's title, summary and size, Edit, Export only this chapter, and join with the next chapter
(two clicks; no messages are deleted). Each message has an "End the chapter here" button, and the ⋯ menu has
"End this chapter…". The chat shows "❦ End of Chapter One · title" after the last message and a CHAPTER TWO
heading before the next; the visual novel shows a title card that fades in when you reach a chapter's first page,
and the backlog has the headings too.

**The chapter window** (`ChapterDialog.tsx`). "Suggest with AI" (`ChatService.suggestChapter`) sends the AI only
that chapter as a script, not the whole story prompt, so a long chapter still fits (if it doesn't, the start and
the end are kept, the middle is left out) and the summary is about that chapter only. It answers
`TITLE: … SUMMARY: …`, read leniently (`parseChapterSuggestion`: thinking, bold and quotes removed). Nothing is
saved until you press Save.

**What the narrator gets.** Summaries are only for you: they are never part of the prompt, so chapters take no
room from memories. The one exception is a single short line, only in the first reply after you end a chapter
("your reply opens Chapter 3; begin it like the first page of a new chapter"), shown as "New chapter" in Prompt
preview. `startsNewChapter()` decides when: the last message before your newest message(s) ends a chapter and
the narrator hasn't written since.

**Recap per chapter.** Previously on… now says which chapter you are in, and asks the AI to recap mainly that
chapter (or, right after a break, the chapter that just ended). Under the recap, "The story so far" lists the
earlier chapters with their summaries.

**Export** (`src/main/export/`). The export window offers PDF, Ebook (EPUB), Story book web page and Plain text,
the whole story or one chapter, pictures on or off, and chapter summaries in the contents. Chapters come from your
breaks; chats without breaks still use named bookmarks as chapter starts, like before. The book has a title page
with the cast (characters with a portrait who actually speak), a contents page with links, a heading per chapter
("Chapter One"), portraits beside lines and CGs after the message they were made for.
 * **PDF** (`pdf.ts`): the story book page is printed by Electron (`webContents.printToPDF`) in a hidden window
   with scripts off: A5 pages, page numbers, every chapter on a new page, PDF bookmarks from the headings.
 * **EPUB** (`epub.ts`, `zip.ts`): an ebook is a ZIP of XHTML pages. The book markup is written as valid XHTML so
   the same functions build both. One page per chapter, pictures as files, an EPUB 3 contents page and an EPUB 2
   `toc.ncx` for older readers. `zip.ts` is a small ZIP writer (Node's built-in deflate) so no library is needed;
   `mimetype` is the first file and stored uncompressed, as the EPUB rules require.
All chat text is escaped in every format.

## 35. Character spotlight and outfit sets

**Character spotlight** (`shared/spotlight.ts`, `main/chat/spotlight.ts`, `SpotlightDialog.tsx`).
In a story that runs for weeks the narrator tends to reuse the same few characters. The
spotlight counts, along the branch you are on, how many messages ago each character was
last named. It watches original characters (the OC tag, `details.original`), everyone who
has been in at least two messages of this story, and anyone you "keep". When someone has
been away longer than the chat's setting (25 messages by default), the narrator gets ONE
short "Spotlight" line naming at most two characters, the longest away first (never seen
counts as away the whole story), so everyone takes turns. "Bring back" asks for someone in
the next reply and stays until a reply names them; "Leave out" never suggests them.
Choices live on the chat (`conversations.spotlight`, JSON, migration 25). The note costs a
few dozen tokens, so it never crowds out saved memories.

**Outfit sets** (`shared/outfits.ts`). A picture can be marked with an outfit
(`images.outfit`, migration 25; `outfit` in the library's images.json). Pictures with the
same outfit are a set: a plain picture plus expressions. Pictures without one are the usual
look (the portrait's outfit). What someone wears is read from the story: your choice in
"Who's here", else the narrator's tag `(Mira) [outfit: pajamas]`, else words (their own
action lines, or narration about them with a change-of-clothes word such as "changes into"),
else the usual look. It sticks until the story changes it. The visual novel stage and the
classic chat both use it (`outfitsAt` / `outfitsByMessage` in novelScene.ts). The prompt's
"Outfits" part lists only characters with two or more outfits (at most 12, scene first).

## 36. Who turns up when you don't name anyone (`src/main/chat/castHint.ts`)

When your newest message brings in people without naming them ("a couple of other students",
"someone in the next room", "a teacher walks past"), small local models used the most famous
characters every time. Now the app picks four characters who fit and adds one out-of-character
note at the end of the prompt (like the spotlight), and the narrator chooses among them. The
names are never shown to you, so it stays a surprise.

- **Who fits:** students for student words, staff for teacher words, anyone for "someone",
  "voices" or "footsteps" (students when the scene is in the dorms or a classroom).
- **Same place as you:** characters whose one-line role shares every capitalised word of yours
  ("Silverbrook Academy"), unless fewer than four do.
- **Variety:** chosen at random; anyone in the last six messages is less likely. Canon and OCs
  alike. Your own companions (whose line names you) and anyone the message names are left out.
- Costs about 60 tokens, only on replies to such a message. Prompt preview shows it as
  "Who could be there".

**New arrivals the narrator adds by itself (2026-12-10).** Gemma also brought the most famous characters in
unasked, right after a surprise pick worked. On every other narrator reply, the same end note now
says: if anyone new arrives (only if the scene calls for it), take them from four random fitting
characters; everyone already in the scene stays. It never names anyone to keep away (someone the player
becomes inseparable from must never be pushed out). About 50 tokens.

## 37. Pictures made on your own PC (`localClient.ts`, `comfyClient.ts`, `shared/lora.ts`)

**Settings → Pictures → Picture maker** picks who makes every picture: NovelAI (your
account) or a picture program on this PC. All the pictures windows (portraits,
expression packs, backgrounds, maps, CGs) build the same job either way; only the
main process decides where it goes (`NovelAiService.make`).

**Why the "A1111" API.** KoboldCpp, Stable Diffusion WebUI Forge and Automatic1111 all
answer `POST /sdapi/v1/txt2img`, so one small client covers all three. KoboldCpp is the
easy one for Worldkeeper: it is already running for the chat AI, and loading an image
model in its Image Gen tab is enough. Forge and Automatic1111 need `--api`.

**What is different from NovelAI:**
- NovelAI V4+ has one prompt per character; local programs have one prompt, so character
  prompts are added to the main prompt (`flattenPrompt`).
- The model, sampler and address come from Settings, not from each window. The NovelAI
  model name in a job is ignored.
- Character references (NovelAI's Precise Reference) have no local equivalent here, so the
  windows hide them and the service refuses a local job that has one.
- No Anlas, no account line: the cost line says "free, can take a while".

**Expression packs still work.** A local picture is saved with a `parameters` note in the
PNG, in the same format Forge and Automatic1111 use (prompt, `Negative prompt:`, then
`Steps: …, Sampler: …, Seed: …, Size: …`). `pngMeta.infoFromParameters` reads that back,
so a pack can remake the picture with the same seed and only the face tags changed. It
also reads pictures you made in Forge yourself. When a picture has both NovelAI and
A1111 notes, NovelAI's wins.

**ComfyUI** is the third picture maker. ComfyUI has no fixed "make a picture" call; it
runs workflows. `comfyClient.buildComfyWorkflow` writes a small standard one for each
picture (checkpoint → LoRAs → prompts → empty picture → KSampler → VAE decode → preview),
queues it with `POST /prompt`, asks `GET /history/<id>` once a second until it is done,
and downloads the picture with `GET /view`. The preview box keeps pictures in ComfyUI's
temp folder, so its output folder doesn't fill up. Stop also sends `POST /interrupt`, so
the graphics card is free again at once. "Check connection" reads ComfyUI's own lists
(`/object_info`): checkpoints, LoRAs, samplers and schedulers.

**LoRAs per character** (migration 28, table `character_loras`; for library personas a
`loras` map in `Images\images.json`). The pictures window has a LoRA line: file name,
strength, trigger words. A persona's LoRA is copied into a universe with its pictures the
first time it is played there. When pictures are made on this PC:
- portraits and expression packs add the character's own LoRA;
- CGs add the LoRAs of everyone in the scene who has one (tick boxes to leave some out).

The LoRA travels inside the prompt as Forge's own syntax, `<lora:file:0.8>`, plus the
trigger words. Forge and Automatic1111 read that directly. For ComfyUI the main process
takes the tags out again (`parseLoraTags`), finds each file in ComfyUI's LoRA list
(`findLoraFile`: exact, without ".safetensors", or in any folder) and chains one
LoraLoader box per LoRA. For NovelAI the tags are removed (`stripLoraTags`). Because the
tag stays in the prompt saved inside the picture, an expression pack made from it keeps
the LoRA too.

## 38. Long stories: keeping the notes and the memories in proportion

A 300-turn simulated story (a fake AI that writes notes and finds memories,
the real picker, summary and refresh code) showed three ways a long roleplay
slowly lost track. Fixed in `promptBuilder.ts`, `memoryPicker.ts` and `context/`:

1. **Everyone ever met came back on every reply.** The memory picker read the whole
   Story so far as "the scene", so after the first refresh about 20 full character
   sheets (mostly people from old chapters) filled the memory budget on every reply,
   and the story's own events were pushed out (0 events sent). Now only the "now"
   headings of the notes count as the scene (`sceneNotes`): Current scene,
   Characters present, Ongoing conversation, Unresolved actions, Current
   circumstances. The whole summary is still sent; it just doesn't pick memories.
2. **Every event you were in counted as connected.** You take part in nearly every
   event of your own story, so a long story's events all qualified, oldest first.
   Now an event is "connected" only when someone in the scene besides you was there,
   newest first, at most 8 (`LINKED_EVENTS_MAX`). Older ones still come in when the
   scene is about them (search by meaning and keywords).
3. **The notes grew until they were cut off.** Each refresh rewrote the notes a bit
   longer. After about six refreshes they hit the reply limit (sooner with a thinking
   model, which spends part of it thinking), and because Story so far is the last
   heading, every cut-off summary lost its newest events: from then on nothing new
   was added. Now the summary is given a word budget (`summaryWordTarget`: a twelfth
   of the context, at most 0.6 of the helper length) and told to merge older events
   into shorter lines. A summary that is still cut off is written once more, asked to
   be shorter, before it is kept.

## 39. Releases and the downloadable version

The downloadable version is built by GitHub, not on anyone's PC: publishing a release on GitHub
(with a tag like `v0.2.0`) runs `.github/workflows/release.yml` on a Windows machine at GitHub. It
runs the tests, sets the version from the tag (a tag that isn't a version number stops it), builds
with `WK_RELEASE=1` and attaches `Worldkeeper-Setup-<version>.exe`, its `.blockmap`, `latest.yml`
and `docs/Worldkeeper-Guide.pdf` to the release. It can also be run by hand (Actions → Release →
Run workflow) for an existing release's tag. A second job does the same on Linux and attaches
`Worldkeeper-<version>.AppImage` with `latest-linux.yml` (electron-updater updates an AppImage in place).

`WK_RELEASE=1` bakes `__BUILD_CHANNEL__ = 'release'` into the app (`electron.vite.config.mts`), and
the workflow passes the repository as electron-builder's publish setting, which writes
`resources/app-update.yml`. Such a copy uses `main/updates/releaseUpdater.ts` instead of the
code-folder updater: Check for updates reads `latest.yml` from the newest published release
(electron-updater), and Update now downloads the installer, checks its sha512 checksum and runs it
quietly (`quitAndInstall(true, true)`). Downloads never start, and nothing installs on quit, without
pressing Update now. A copy built on your own PC (no `WK_RELEASE`) keeps the code-folder updater.
