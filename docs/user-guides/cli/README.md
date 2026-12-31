# Ankiniki CLI — Hands-On Guide

A practical guide to using the `ankiniki` command-line tool to create, study, and manage Anki flashcards from your terminal.

> **Japanese version:** [日本語版はこちら](../../ja/user-guides/cli/README.md)

---

## Prerequisites

Before using the CLI you need:

1. **Anki desktop** running on your machine
2. **AnkiConnect addon** installed in Anki (code: `2055492159`)
   - Anki → Tools → Add-ons → Get Add-ons → enter the code
3. **Optional ML service** only for `note generate`. The CLI calls it
   directly at `mlServiceUrl` (default `http://localhost:8000`); no other
   command needs it, and the CLI does not start it for you.
   ```bash
   # From the project root (first time: mise exec -- npm run ml-service:install)
   mise exec -- npm run ml-service:dev
   ```

---

## Installation

```bash
# From the project root, build the CLI
mise exec -- npm run build --workspace=@ankiniki/cli

# Run directly (dev mode, no build needed)
cd apps/cli
mise exec -- npm run dev -- <command>

# Or after build
node apps/cli/dist/index.js <command>
```

---

## Quick Start

```bash
# Check everything is working
ankiniki status
ankiniki config --show

# Add your first card
ankiniki note add "My Deck" "What is a closure?" "A function that captures its enclosing scope"

# List cards in a deck
ankiniki note list "My Deck"

# Study a deck
ankiniki study "My Deck"
```

---

## Command overview

Commands are grouped into two main areas — **`note`** for card operations and **`deck`** for deck management — plus standalone utility commands.

```
ankiniki note add        Create a new flashcard
ankiniki note list       List cards in a deck
ankiniki note edit       Edit a card in $EDITOR
ankiniki note delete     Delete a card by note ID
ankiniki note generate   AI-generate cards from a file or stdin
ankiniki note import     Bulk import from CSV / JSON / Markdown
ankiniki note tag        Bulk add/remove tags on matched notes

ankiniki deck list       List all decks with card counts
ankiniki deck create     Create a new deck
ankiniki deck delete     Delete a deck and its cards

ankiniki media check     List media files that no note uses
ankiniki media clean     Move unused media files to Anki's trash

ankiniki export          Export a deck to .apkg / CSV / JSON / exchange archive
ankiniki bundle          Build .apkg offline (no Anki required)
ankiniki study           In-terminal study session
ankiniki stats           Review statistics dashboard
ankiniki sync            Trigger AnkiWeb sync
ankiniki status          Check Anki + optional ML service
ankiniki config          Manage settings
```

---

## `note add` — Create a flashcard

```bash
ankiniki note add [deck] [front] [back]
```

**Examples:**

```bash
# Positional arguments (fastest)
ankiniki note add "JavaScript" "What is hoisting?" "Moving declarations to the top of scope"

# With tags and model
ankiniki note add "Rust" "What is ownership?" "Each value has one owner" \
  --tags "rust,memory,ownership" \
  --model "Basic"

# Use default deck (set via config)
ankiniki note add "What is a monad?" "A monoid in the category of endofunctors"

# Interactive mode — prompts for everything
ankiniki note add --interactive
ankiniki note add -i
```

| Option            | Short | Description                        |
| ----------------- | ----- | ---------------------------------- |
| `--tags <tags>`   | `-t`  | Comma-separated tags               |
| `--model <model>` | `-m`  | Card model (default: Basic)        |
| `--interactive`   | `-i`  | Interactive prompts for all fields |

---

## `note list` — Browse cards in a deck

```bash
ankiniki note list <deck> [--limit <n>]
```

**Examples:**

```bash
ankiniki note list "JavaScript"
ankiniki note list "JavaScript" --limit 50
```

| Option        | Short | Description               |
| ------------- | ----- | ------------------------- |
| `--limit <n>` | `-l`  | Max results (default: 10) |

---

## `note edit` — Edit a card

Search for notes by query, pick from the results, then edit fields in `$EDITOR`.

```bash
ankiniki note edit <query> [--deck <name>] [--limit <n>]
```

**Examples:**

```bash
# Find by keyword
ankiniki note edit "hoisting"

# Scope to a deck
ankiniki note edit "tag:js" --deck "JavaScript"

# Cap results shown in picker
ankiniki note edit "added:1" --limit 5
```

---

## `note delete` — Remove a card

```bash
ankiniki note delete <noteId> [--force]
```

Note IDs are shown by `ankiniki note list <deck>`.

```bash
ankiniki note list "JavaScript"
# → 1. Card ID: 1700000001
#      Front: What is hoisting?

ankiniki note delete 1700000001
ankiniki note delete 1700000001 --force   # skip confirmation
```

---

## `note generate` — AI-generate cards

Generate flashcards from a file or piped content using the optional ML service.

```bash
ankiniki note generate <file>   [options]
ankiniki note generate --stdin  [options]
```

**Examples:**

```bash
# Generate from a file (content type auto-detected from extension)
ankiniki note generate README.md --deck "Docs"
ankiniki note generate src/auth.ts --deck "Code" --lang typescript

# Pipe content in
cat CHANGELOG.md | ankiniki note generate --stdin --deck "Releases"
git diff HEAD~1 | ankiniki note generate --stdin --content-type code --deck "Review"

# Non-interactive
ankiniki note generate README.md --deck "Docs" --yes
```

| Option                  | Short | Description                                    |
| ----------------------- | ----- | ---------------------------------------------- |
| `--stdin`               |       | Read content from stdin                        |
| `--deck <deck>`         | `-d`  | Target deck                                    |
| `--content-type <type>` | `-t`  | `code` \| `markdown` \| `text` (auto-detected) |
| `--difficulty <level>`  |       | `beginner` \| `intermediate` \| `advanced`     |
| `--max-cards <n>`       | `-n`  | Max cards to generate (default: 5)             |
| `--lang <language>`     |       | Programming language hint (for code files)     |
| `--tags <tags>`         |       | Additional tags (comma-separated)              |
| `--yes`                 | `-y`  | Add all generated cards without confirmation   |

---

## `note import` — Bulk import from file

Format is **auto-detected from the file extension** (`.csv`, `.json`, `.md`,
`.zip` for exchange archives).

```bash
ankiniki note import <file> [options]
```

### Exchange archive

```bash
ankiniki note import programming.zip --preview   # show the plan only
ankiniki note import programming.zip             # show the plan, then import
```

Verifies the archive and plans the import by reading Anki: models to create,
identical or conflicting (kind, field order, templates, CSS); media to store,
already identical or conflicting (same name, different content); decks to create;
notes to create as new notes, cards to move to their own decks, and notes Anki
would reject as duplicates. With `--preview` nothing is written.

Without `--preview`, the import writes nothing and exits with status 1 if the
plan has any conflict or blocked note. Otherwise it creates the models and decks,
stores the media (never overwriting a file), adds each note with its raw fields
and tags, and moves each card to its archived deck. Importing the same archive
again is refused because the notes are duplicates. If a write fails partway, the
import stops, reports what was already written and exits with status 1; written
items are not rolled back. Scheduling, review history, note GUIDs and deck options
are not imported.

#### Update existing notes

```bash
ankiniki note import programming.zip --update --preview   # show every change
ankiniki note import programming.zip --update             # show, ask, then write
ankiniki note import programming.zip --update --backup ./backups
```

With `--update`, a note that already exists is updated instead of refused. Two
notes are the same when their models are identical and they have the same note ID
or, failing that, the same first field. Only differing fields are replaced and
missing tags are added; tags are never removed, and decks and scheduling of
existing cards stay as they are. Notes without a counterpart are created.

The plan shows each changed field before and after. Updating asks for
confirmation; `--yes` skips it and is required without a terminal. Nothing is
written if a note could be more than one note, or was edited in Anki after the
archive was created; `--overwrite-newer` overwrites such later edits.

Before writing, the replaced text and the added tags are recorded in
`~/.ankiniki/updates` on this computer, in plain text; if that fails, no note is
changed. `note undo` puts them back:

```bash
ankiniki note undo --list                # recorded updates, newest first
ankiniki note undo --preview             # what undoing the latest would change
ankiniki note undo <id>                  # show, ask, then write (--yes skips it)
```

Notes whose recorded text was edited in Anki after the update are listed and left
alone, as are created notes. The desktop uses the same records. Records are never
deleted automatically.

`--backup <folder>` additionally saves, before the update, the
decks of the changed notes as `.apkg` files with scheduling, and changes nothing
if that fails. Anki must be running on the same computer. See
[what a backup restores](../../reference/deck-backup.md) and the
[matching rules](../../reference/exchange-archive.md#既存ノートの更新).

### Update existing notes from JSON

```bash
ankiniki export "English" english.json --format json
# edit english.json
ankiniki note import english.json --update --preview   # show every change
ankiniki note import english.json --update             # show, ask, then write
```

With `--update`, an entry with a `noteId` changes that note, and one without is
added to its `deckName`. Without `--update`, every entry becomes a new note.

- Fields that differ are replaced; fields the entry does not have stay.
- The note's tags become those of the entry, so **a tag missing from `tags` is
  removed**. This includes tags Anki added after the export, such as `leech`. The
  plan lists every removed tag. An entry without `tags` leaves them alone.
- Scheduling, review history, and the decks of existing cards stay as they are. A
  changed `deckName` does not move a card.
- Notes in those decks that the file does not have are listed, never deleted.

Nothing is written if an entry is unclear: a `noteId` that is not in Anki or
occurs twice, another model, an unknown field, or a new note Anki would reject.
`--yes`, `--backup <folder>` and `note undo` work as for
[archives](#update-existing-notes).

**The file does not say when it was exported**, so edits made in Anki since then
look like any other difference and are replaced. Export right before editing, and
check the old text in the plan. Export again after adding notes, so that they have
their `noteId`.

### CSV

```bash
ankiniki note import cards.csv
ankiniki note import cards.csv --preview          # dry run
ankiniki note import cards.csv --deck "JavaScript" --tags "imported,js"
```

**CSV format:**

```csv
Front,Back,Deck,Tags,Model
"What is a closure?","A function capturing its enclosing scope","JavaScript","js,closures","Basic"
```

Custom column mapping:

```bash
ankiniki note import cards.csv \
  --mapping '{"front":"Question","back":"Answer","deck":"Subject"}'
```

### JSON

```bash
ankiniki note import cards.json
ankiniki note import cards.json --deck "Rust"
```

```json
[
  {
    "front": "What is ownership?",
    "back": "Each value in Rust has one owner.",
    "deck": "Rust",
    "tags": ["rust", "memory"]
  }
]
```

### Markdown

```bash
ankiniki note import cards.md
ankiniki note import cards.md --preview
```

```markdown
---
deck: Programming::TypeScript
tags: [typescript, types]
---

## What is a union type?

**Front:** What is a union type?
**Back:** A type that can be one of several types, written as `A | B`.
```

### Common options

| Option               | Short | Description                             |
| -------------------- | ----- | --------------------------------------- |
| `--format <fmt>`     | `-f`  | Force format: `csv`, `json`, `markdown` |
| `--deck <deck>`      |       | Default deck                            |
| `--model <model>`    |       | Card model (default: Basic)             |
| `--tags <tags>`      |       | Extra tags (comma-separated)            |
| `--preview`          | `-p`  | Dry run — show what would be imported   |
| `--delimiter <char>` | `-d`  | CSV delimiter (default: `,`)            |
| `--mapping <json>`   |       | Custom CSV column mapping               |

---

## `note tag` — Bulk tag management

Add or remove tags across all notes matching an AnkiConnect query.

```bash
ankiniki note tag <query> --add <tags> [--remove <tags>] [--deck <name>] [--yes]
```

**Examples:**

```bash
# Tag all notes in a deck
ankiniki note tag "deck:Japanese" --add "n+1,active"

# Rename a tag across all notes
ankiniki note tag "tag:old-tag" --remove "old-tag" --add "new-tag" --yes

# Tag this week's new notes
ankiniki note tag "added:7" --add "this-week" --yes
```

| Option            | Short | Description                     |
| ----------------- | ----- | ------------------------------- |
| `--add <tags>`    |       | Comma-separated tags to add     |
| `--remove <tags>` |       | Comma-separated tags to remove  |
| `--deck <name>`   | `-d`  | Scope search to a specific deck |
| `--yes`           | `-y`  | Skip confirmation prompt        |

---

## `deck` — Manage decks

```bash
ankiniki deck list
ankiniki deck create "Programming::TypeScript"
ankiniki deck delete "Old Deck"
ankiniki deck delete "Old Deck" --force    # skip confirmation
```

> `deck delete` removes the deck **and all its cards**. A confirmation prompt is shown by default.

---

## `export` — Export a deck

```bash
ankiniki export <deck> [output] [--format apkg|csv|json|archive] [--query <query>] [--include-sched]
```

| Format    | Description                                                                   |
| --------- | ----------------------------------------------------------------------------- |
| `apkg`    | Anki package — import directly into Anki (default)                            |
| `csv`     | Spreadsheet-friendly, all fields + tags                                       |
| `json`    | Machine-readable array of note objects                                        |
| `archive` | Exchange archive (.zip): notes, models, each card's deck and referenced media |

**Examples:**

```bash
ankiniki export "JavaScript"                             # → JavaScript.apkg
ankiniki export "JavaScript" --format csv               # → JavaScript.csv
ankiniki export "JavaScript" --format json              # → JavaScript.json
ankiniki export "JavaScript" notes.apkg --include-sched
ankiniki export "JavaScript" --format csv --query "tag:hard"
ankiniki export "JavaScript" --format archive           # → JavaScript.zip
```

With `--include-sched`, an `apkg` is a [backup](../../reference/deck-backup.md) of
the deck. Cards that a filtered deck has borrowed are not in it; a warning says
how many.

The deck is matched by its exact name, with its subdecks: `*` and `_` are not
wildcards here. `--query` only narrows that deck, also when it contains `or`.
The same holds for `--deck` of `note edit` and `note tag`.

`archive` writes the [exchange archive](../../reference/exchange-archive.md):
raw field values, model fields/templates/CSS, the deck of every card (cards of
the selected notes in other decks are included) and the media files they
reference. It does not include scheduling, review history, note GUIDs or deck
options. The export fails without writing anything if a referenced media file is
missing or your AnkiConnect lacks a required action. Import it with
`note import <file>.zip` (add `--preview` to see the plan first).

---

## `content split-audio` — Cut a recording into clips

```bash
ankiniki content split-audio track.mp3 clips --preview         # list the parts
ankiniki content split-audio track.mp3 clips                   # one clip for each part
ankiniki content split-audio track.mp3 clips --clips 1+2,3,4+5 # choose and join parts
```

Finds the spoken parts between silences and saves them as
`clips/track-01.mp3`, `track-02.mp3` and so on, for the `audio-response`
activities of a [lesson](../../reference/content-package.md). MP3 only. The sound
is copied, not encoded again, so clips start and end within a frame (24 to 72
ms) of the place asked for. Anki and ffmpeg are not needed.

| Option                    | Default | Description                                       |
| ------------------------- | ------- | ------------------------------------------------- |
| `--preview`               |         | List parts and clips without writing              |
| `--threshold <dB>`        | `-42`   | Quieter than this is silence; 0 is the loudest    |
| `--min-silence <seconds>` | `0.4`   | Shorter silences do not end a part                |
| `--pad-before <seconds>`  | `0.3`   | Kept before each part                             |
| `--pad-after <seconds>`   | `0.4`   | Kept after each part                              |
| `--clips <list>`          |         | Parts to save, by number; `+` joins them          |
| `--force`                 |         | Replace existing clips                            |
| `--json`                  |         | Write a JSON summary; failures are JSON on stderr |

If words are cut off or parts are missing, lower the threshold (`-50`). If noise
keeps parts together, raise it (`-35`). Keep recordings you may not share out of
public repositories.

---

## `content draft-audio` — Draft a lesson from recordings

```bash
ankiniki content split-audio track.mp3 clips --clips 1+2,3,4+5,6
ankiniki content draft-audio clips --package-id my.drills.unit-1
# read and correct clips/lesson.md, then
ankiniki content push clips/lesson.md --deck "English::Drills"
```

Writes `clips/lesson.md` with one `audio-response` item for each pair of clips: a
cue, then its answer, in order of file name. A speech model on your computer
writes the text. **It is a draft**: the model makes mistakes, mostly in names, so
read all of it before you learn from it.

**Install speech recognition once** (about 300 MB; the CLI prints this command
with your folder when it is missing):

```bash
npm install --prefix ~/.ankiniki/speech @huggingface/transformers@4.4.0
```

The first run then downloads the model from huggingface.co (about 250 MB).
Clips never leave your computer, and later runs work offline.

| Option                         | Default                          | Description                                       |
| ------------------------------ | -------------------------------- | ------------------------------------------------- |
| `--package-id <id>`            |                                  | Required. Keep it once cards exist                |
| `--title <text>`               | folder name                      | Title of the lesson                               |
| `--single`                     |                                  | Each clip is an item of its own: hear it, say it  |
| `--prompt <text>`              | `Listen and respond.`            | Shown while the cue plays                         |
| `--response-seconds <seconds>` | `3`                              | Time to answer, 0 for no limit                    |
| `--compare <folder>`           |                                  | Another reading of the clips; lists what differs  |
| `--corrections <file>`         | `corrections.json` in the folder | `{ "heard": "correct" }`, applied on every run    |
| `--language <code>`            | `en`                             | Language spoken in the clips                      |
| `--model <name>`               | `onnx-community/whisper-small`   | Whisper model in ONNX format                      |
| `--threads <count>`            | `1`                              | CPU threads                                       |
| `--speech-dir <folder>`        | `~/.ankiniki/speech`             | Speech package and models                         |
| `--force`                      |                                  | Replace `lesson.md`, **with your edits in it**    |
| `--json`                       |                                  | Write a JSON summary; failures are JSON on stderr |

What was heard is kept in `transcripts.json` by the clips, so running it again is
quick. Put corrections that should survive that in `corrections.json`. Clips can
be up to 30 seconds long. Item IDs come from the file names: renaming a clip makes
a new card.

---

## `content push` — Send a lesson to Anki

```bash
ankiniki content push lesson.md --deck "English::Speaking" --preview
ankiniki content push lesson.md --deck "English::Speaking"
```

Adds the new items of a [lesson](../../reference/content-package.md) and shows
changed ones before replacing their text (`--yes` skips the question). New items
are added in the order of the lesson. Scheduling and existing cards' order
stay. Items removed from the lesson are named, not deleted. Anki must be running.
To study without Anki, write an archive with
`content export lesson.md lesson.zip` and add it on the desktop's
**On this computer** screen.

---

## `media` — Find and remove unused media

```bash
ankiniki media check          # list unused lesson audio and missing files
ankiniki media clean          # show the list, ask, then remove
ankiniki media check --all    # every file, not only lesson audio
```

Sending a lesson whose audio changed leaves the old file in Anki. By default
these commands look only at the audio of lessons (`ankiniki-*`), but in every note
and note type of the open profile. `--yes` skips the question of `clean`, and
`check --json` writes the result as JSON.

Removed files go to Anki's media trash. Until you empty it, Anki's **Tools >
Check Media > Restore Deleted** brings them back. The next sync removes them from
AnkiWeb and your other devices.

With `--all`, check the list before you agree. A file counts as used if its name
appears anywhere, so some unused files stay. Files whose name starts with `_` and
LaTeX images are never listed. Files are listed by mistake if a template puts their
name together, as in `{{Word}}.mp3` (the command warns about such note types), or if
they are only in a note you have not added yet.

---

## `restore` — Restore a deck backup

```bash
ankiniki restore rust-deck.apkg --preview       # what would come back
ankiniki restore rust-deck.apkg                 # show, ask, then import
ankiniki restore rust-deck.apkg --open-in-anki  # choose the options in Anki
```

Notes that are no longer in Anki come back with their scheduling and review
history. Notes that are still there keep their text and scheduling, unless the
file has a newer edit of the text. No import setting rewinds the scheduling of
cards that still exist. To get back other changed text, use
[`note undo`](#update-existing-notes) after an update, or `--open-in-anki` and set
Anki to always update notes. Anki must be running on the same computer.
`--yes` skips the question and is required without a terminal. Details:
[what a backup restores](../../reference/deck-backup.md).

---

## `stats` — Review statistics

```bash
ankiniki stats                     # full dashboard
ankiniki stats --brief             # one-line summary (e.g. for status bars)
ankiniki stats --deck "JavaScript" # scope to one deck
```

---

## `sync` — AnkiWeb sync

```bash
ankiniki sync
```

Triggers the same sync as Anki's built-in "Sync" button. Requires an AnkiWeb account configured in Anki.

---

## `config` — Settings

```bash
ankiniki config --show
ankiniki config --set defaultDeck=JavaScript
ankiniki config --set mlServiceUrl=http://localhost:8000
ankiniki config --edit
ankiniki config --reset
```

| Key              | Default                 | Description                             |
| ---------------- | ----------------------- | --------------------------------------- |
| `ankiConnectUrl` | `http://localhost:8765` | AnkiConnect API endpoint                |
| `mlServiceUrl`   | `http://localhost:8000` | Optional ML service (for generate only) |
| `defaultDeck`    | `Default`               | Deck used when none is specified        |
| `defaultModel`   | `Basic`                 | Card model used when none is specified  |
| `debugMode`      | `false`                 | Verbose logging                         |

Config is saved at `~/.ankiniki.json`.

---

## Common workflows

### Capture while coding

```bash
ankiniki note add "Rust" \
  "What does \`Option::unwrap_or_else\` do?" \
  "Returns the value or calls a closure to compute a fallback" \
  --tags "rust,option"
```

### Batch import from study notes

```bash
ankiniki note import study-notes.md --preview
ankiniki note import study-notes.md
```

### AI-generate cards from a PR diff

```bash
git diff main | ankiniki note generate --stdin --content-type code --deck "Review" --yes
```

### Daily review

```bash
ankiniki study "Programming" --count 10 --random
```

### Back up a deck

```bash
ankiniki export "Programming::Rust" rust-deck.apkg --include-sched
```

### Rename a tag across a deck

```bash
ankiniki note tag "deck:Japanese" --remove "todo" --add "done" --yes
```

---

## Troubleshooting

| Problem                                          | Fix                                                                                    |
| ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `Cannot connect to Anki`                         | Make sure Anki desktop is open and AnkiConnect is installed                            |
| `Deck does not exist`                            | Create the deck with `ankiniki deck create "<name>"` or check spelling                 |
| `Import failed: Failed to communicate with Anki` | Check Anki is running with AnkiConnect and `ankiConnectUrl` is correct                 |
| `Model does not exist`                           | Use `ankiniki deck list` to see decks, then check model names in Anki desktop settings |

AnkiConnect status: open `http://localhost:8765` in a browser — it should return a version number.
