# Worldkeeper

A free Windows app for long roleplay stories, told by a **narrator** in a **world that remembers**.

Most roleplay apps are built around chatting with one character. Worldkeeper is built around a
world: a narrator tells the story, everyone in it can appear, and the app keeps a structured
memory of characters, places, factions, relationships and events, so the AI doesn't forget what
happened weeks ago. Nothing goes into memory without your OK.

It works with a model on your own PC (KoboldCpp, Ollama, LM Studio, text-generation-webui) or an online service (OpenRouter, or anything OpenAI-compatible).

## Download

1. Go to the **[Releases page](../../releases/latest)** and download `Worldkeeper-Setup-<version>.exe`.
2. Run it. Windows may say **"Windows protected your PC"**, because the installer isn't signed
   (signing certificates cost money). Click **More info → Run anyway**.
3. Worldkeeper updates itself: **Settings → Updates → Check for updates**.

New here? The **[illustrated guide](docs/Worldkeeper-Guide.pdf)** walks you through everything.

Needs Windows 10 or 11 (64-bit).

**On Linux:** download `Worldkeeper-<version>.AppImage` from the same page, make it runnable
(`chmod +x Worldkeeper-*.AppImage`, or right-click → Properties → "Allow executing as program")
and double-click it. It updates itself the same way.

## What it does

- **Universes**: each world is its own project with its own database, so stories never bleed
  into each other.
- **Narrator chats**: one narrator per world, with a writing style, genre and mood, and the
  world's lore. Rerolls and edits keep every old version, so nothing is lost.
- **Memory you approve**: the AI suggests facts from your story; you approve, edit or reject
  them. Every saved fact links back to the message it came from, with full edit history.
- **Smart context**: only the memories that matter to the current scene are sent, and long
  stories are summarised automatically, so stories can run for weeks.
- **World tools**: world editor, timeline, map, calendar, rumour board, story threads,
  relationship web, character diaries, chapters, checkpoints and "what if" routes.
- **Characters**: your own personas, portraits, expression pictures, outfits, bonds.
- **Visual novel mode**: portraits on stage, scene backgrounds and big story pictures (CGs).
  Pictures can be made with NovelAI (your own key) or locally (Forge, KoboldCpp or ComfyUI).
- **Import**: character cards and lorebooks (SillyTavern format). Worldkeeper ships with none:
  bring your own.
- **Backups**: automatic, with safe restore. Export stories to PDF or EPUB.
- **Themes**: Midnight, Cursed Energy (ink and parchment), Neon Grid, Sakura Academy, Pastel Circus.

## Getting started

### With KoboldCpp (a model on your own PC)

1. Start **KoboldCpp** and load a model. Note the **context size** you pick.
2. In Worldkeeper, open **Settings**. Choose **KoboldCpp (local)**; the address should be
   `http://localhost:5001/v1`. Click **Test connection**.
3. Under **AI replies**, set **Context size** to the same number as in KoboldCpp, then
   **Save changes**.
4. Create a universe, set up its **Narrator**, then start a **New story**.

### With Ollama

1. Install **Ollama** and pull a model, for example `ollama pull llama3.1:8b`.
2. Ollama keeps a short memory by default. For long stories, set the environment variable
   `OLLAMA_CONTEXT_LENGTH` (for example `16384`) and restart Ollama.
3. In **Settings**, choose **Ollama (local)** (address `http://localhost:11434/v1`), click
   **Test connection**, then click your model's name to use it.
4. Set **Context size** to the same number as `OLLAMA_CONTEXT_LENGTH` and **Save changes**.

### Other servers

| Server type | Address it fills in | Model name |
| --- | --- | --- |
| LM Studio (local) | `http://localhost:1234/v1` (turn on its local server) | optional |
| text-generation-webui (local) | `http://127.0.0.1:5000/v1` (start it with `--api`) | optional |
| OpenRouter (online) | `https://openrouter.ai/api/v1` + your API key | needed |
| Other OpenAI-compatible | any server with the OpenAI chat API (vLLM, llama.cpp server, OpenAI...) | needed |

**Test connection** lists the models a server offers; click one to use it. Keys are stored
encrypted with your system's own protection.

### Memory: letting the AI remember your world

1. In a chat, press **Find memories** (top right). The number next to it is how many messages
   have not been read yet. The AI reads them and suggests facts. This can take a minute on a local
   model; **×** cancels it.
2. Click **Memory review** in the sidebar (the number shows how many suggestions are waiting).
   For each suggestion:
   - **Approve** saves it to the world.
   - **Edit** lets you fix it first, then **Save and approve**. The AI's original is kept too.
   - **Reject** throws it away (it stays listed under **Reviewed**).
   Yellow notes tell you what to check, for example a relationship with someone who is not saved
   yet: approve that character first.
3. **World memory** in the sidebar shows everything that has been saved, each entry with the
   words from the chat it came from.

**Automatic scans:** in **Settings → Memory**, tick **Also look for memories automatically** and
choose how many new messages trigger a scan. Suggestions still wait for your approval.

**Good to know:** only the branch on screen is read. A message that an approved memory came from
can't be deleted (so no memory loses its source); suggestions you haven't approved don't block a
delete and are withdrawn instead. Smaller local models sometimes give messy answers: Worldkeeper
skips anything it can't use and tells you how many it skipped. If a scan says the AI did not
answer with JSON, press Find memories again or try a larger model.

### Expressions: faces that change with the story

1. Open a character's pictures (the portrait on their card in **World memory**, or a persona on
   the **Personas** page) and add a picture for each expression.
2. Type or pick the expression in the box under each picture: happy, angry, sad, or anything
   you like ("battle-ready"). Leave the portrait without one: it is the face shown the rest of the time.
3. Chat as usual. The narrator adds a small tag like `(Mira) [angry]` for characters who have
   expression pictures (the tag is hidden), and the matching picture appears beside their lines and
   on the visual novel stage. If the narrator forgets, the face is guessed from what the character
   does, like *(She grins)*.

If the tags confuse your model, untick **Ask the narrator to tag expressions** in
**Settings → Interface**; faces are then only guessed from the words.

## Privacy

Worldkeeper has no account, no tracking and no analytics. Everything stays on your PC in
`%APPDATA%\Worldkeeper`. It only connects to:

- the AI server you set up (your own KoboldCpp, or the service you choose);
- NovelAI or your local picture maker, only if you use pictures;
- Hugging Face, once, to download the small meaning-search model, only if you turn that on;
- GitHub, when you check for updates.

## Building it yourself

You need [Node.js](https://nodejs.org) 22.12 or newer (the LTS installer is fine) and
[Git](https://git-scm.com).

```powershell
git clone <this repository's address>
cd worldkeeper
npm install
npm run dev
```

> If PowerShell says "running scripts is disabled on this system", run
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or use Command Prompt instead.

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the app in development mode (changes show up straight away). |
| `npm test` | Run the automated tests. |
| `npm run typecheck` | Check the TypeScript code for type errors. |
| `npm run package:win` | Make a Windows installer in `dist`. |

A copy you build yourself updates from its code folder instead (Settings → Updates →
Update now: it downloads the newest code with git, builds it and installs it).

Built with Electron, React, TypeScript and SQLite (Node's built-in `node:sqlite`).
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how everything fits together.

**Making a release** (for maintainers): on GitHub, Releases → **Draft a new release**, give it a
new tag that is the version number (like `v0.2.0`) and press **Publish release**. GitHub then
builds the installer and attaches it, with the guide, in about ten minutes.

## Troubleshooting

- **"Could not reach the AI server":** make sure your server (KoboldCpp, Ollama, LM Studio...)
  is running and the address in Settings matches the one it uses (KoboldCpp 5001, Ollama 11434,
  LM Studio 1234), ending in `/v1`.
- **"Choose a model in Settings first":** Ollama, OpenRouter and other online services need a
  model name. Click **Test connection** and pick one from the list.
- **"The AI did not answer with the expected JSON list of facts":** the model wrote something
  other than the requested format. Try again; if it keeps happening, use a larger or
  instruction-tuned model. Nothing is saved when this happens.
- **A blank window:** press `Ctrl+Shift+I` and look at the *Console* tab for red errors.

## License and credits

Worldkeeper is free and open source under the [MIT License](LICENSE).

- Fonts (Chakra Petch, Fredoka, M PLUS Rounded 1c, Playfair Display, Shippori Mincho) are
  under the SIL Open Font License; their license files are in `src/renderer/src/assets/fonts`.
- Meaning search uses the bge-small-en-v1.5 model (MIT), downloaded on first use.
- Icons by [Lucide](https://lucide.dev) (ISC).

Worldkeeper is a fan-made tool for your own stories. It contains no characters, worlds or
artwork from any existing series.
