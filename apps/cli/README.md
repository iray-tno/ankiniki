# Ankiniki CLI

Command-line interface for quick flashcard management with Anki.

## Installation

```bash
# From the project root
mise exec -- npm install
mise exec -- npm run build

# Link globally (optional)
cd apps/cli
mise exec -- npm link
```

## Usage

Use **`note`** for card operations, **`deck`** for deck management and **`content`** for reusable lesson validation and Anki package generation, plus standalone utility commands.

```
ankiniki note <subcommand>   # card/note operations
ankiniki deck <subcommand>   # deck management
ankiniki content validate   # validate lesson content and audio offline
ankiniki content export     # turn a lesson into an .apkg or an exchange archive offline
ankiniki content push       # send a lesson.md to a running Anki, and again after it changed
ankiniki content diff       # check a lesson revision before releasing it
ankiniki export              # export to .apkg / CSV / JSON / exchange archive
ankiniki bundle              # build .apkg offline (no Anki needed)
ankiniki study               # in-terminal study session
ankiniki stats               # review statistics
ankiniki sync                # trigger AnkiWeb sync
ankiniki status              # check connections
ankiniki config              # manage settings
```

### Note commands

```bash
# Add a card
ankiniki note add "JavaScript" "What is hoisting?" "Moving declarations to the top"
ankiniki note add --interactive

# List cards in a deck
ankiniki note list "JavaScript"
ankiniki note list "JavaScript" --limit 20

# Edit a card
ankiniki note edit "hoisting"
ankiniki note edit "tag:js" --deck "JavaScript"

# Delete a card by note ID
ankiniki note delete <noteId>
ankiniki note delete <noteId> --force

# Generate cards with AI from a file
ankiniki note generate README.md --deck "Docs"
ankiniki note generate --stdin --deck "Code Review"

# Import cards from CSV, JSON, Markdown, or an exchange archive
ankiniki note import cards.csv
ankiniki note import cards.md --preview
ankiniki note import programming.zip    # models, media, notes and card decks
ankiniki note import programming.zip --update   # also update existing notes
ankiniki note import javascript.json --update   # from an edited JSON export

# Bulk-manage tags
ankiniki note tag "deck:JavaScript" --add "active" --remove "archived"
ankiniki note tag "added:7" --add "this-week" --yes
```

### Deck commands

```bash
ankiniki deck list
ankiniki deck create "Programming::TypeScript"
ankiniki deck delete "Old Deck"
ankiniki deck delete "Old Deck" --force
```

### Lesson content

```bash
ankiniki content validate docs/examples/content/basic-practice/content.json
ankiniki content validate docs/examples/content/basic-practice/content.json --public --json
ankiniki content export docs/examples/content/basic-practice/content.json practice.apkg --modified-at 2026-10-14T12:00:00Z --public --json
```

Validation checks the v1 lesson schema, identities, audio references, local file
boundaries, byte lengths and SHA-256. `--public` additionally requires explicit
public declarations for the lesson and all assets. Nothing is uploaded and Anki
does not need to be running. Failure returns exit code 1.

`content export` generates a standalone model and one card per activity, with
verified referenced audio. Its required `--modified-at` is a fixed UTC release
time, not the time of each build. Keep identities stable and advance both revision
and release time for updates. Anki's import settings and modification times govern
updates; a newer release can replace learner edits. `--force` explicitly replaces
an existing output file. Export uses the pinned Node.js 24.19 runtime through mise.

`content diff <old> <new>` compares two manifests by `itemId`, `activityId`
and `assetId` and reports field names only, never lesson text. It reads declared
asset metadata, so the old manifest can come from Git history without its audio;
run `content validate` on the new one to check files.

```bash
git show v1:lessons/content.json > old.json
ankiniki content diff old.json lessons/content.json --public --json
```

Errors are a renamed `packageId`, item or activity (Anki GUIDs change), a
content change without a higher `revision`, a lower `revision`, and with
`--public` a new manifest that is not publishable. Warnings are removed
items/activities and visibility or license changes. Exit code 2 means findings
at the `--fail-on` level (`error` by default, `warning` or `never`); 1 means
invalid input.

This is separate from raw note import/export and does not play a session or
restore an arbitrary Anki collection. See [the content contract](../../docs/reference/content-package.md)
and [package export/update rules](../../docs/reference/content-apkg.md).

### Export

```bash
ankiniki export "JavaScript"                             # → JavaScript.apkg
ankiniki export "JavaScript" --format csv               # → JavaScript.csv
ankiniki export "JavaScript" --format json              # → JavaScript.json
ankiniki export "JavaScript" notes.apkg --include-sched
ankiniki export "JavaScript" --format csv --query "tag:hard"
ankiniki export "JavaScript" --format archive           # → JavaScript.zip (models, card decks, media)
```

### Utility commands

```bash
ankiniki stats                        # review dashboard
ankiniki stats --brief                # one-line summary (useful in status bars)
ankiniki stats --deck "JavaScript"    # scoped to one deck

ankiniki sync                         # trigger AnkiWeb sync

ankiniki status                       # check Anki (+ optional ML service)

ankiniki config --show
ankiniki config --set defaultDeck=JavaScript
ankiniki config --edit

ankiniki study "JavaScript"
ankiniki study "JavaScript" --count 20 --random
```

## Configuration

Config is saved at `~/.ankiniki.json`:

```json
{
  "ankiConnectUrl": "http://localhost:8765",
  "defaultDeck": "Default",
  "defaultModel": "Basic",
  "debugMode": false
}
```

## Requirements

- Node.js 18+
- Anki running with AnkiConnect addon
- AnkiConnect addon must allow requests from localhost
