# Roadmap

Updated 2026-12-23. This file separates existing features from planned milestones.

## Existing implementation

- TypeScript CLI with note/deck commands, import/export, offline APKG bundling,
  Anki-based study, statistics and AnkiWeb sync.
- Shared parsers, validation and AnkiConnect client.
- Reusable lesson contracts (v1 plain text and v2 explicit plain/Markdown),
  offline Markdown authoring (`content build`) and validation (`content validate`)
  of declarations, identities, references and local audio integrity; self-authored
  v1 and v2 fixtures.
- Offline lesson revision checks (`content diff`) for identity continuity,
  revision bumps and publication declarations, with CI exit codes.
- Standalone lesson APKG export and public Web bundle export (`content export-web`)
  from v1 and v2 manifests with stable identities, matching revisions, model and
  audio; release timestamps govern Anki's standard update rules.
- UI-agnostic practice session state, audio practice lifecycle controller with
  pluggable `AudioPlaybackAdapter` contract, and browser/local history adapters
  (`packages/learning`), plus Hozo 0.7.0 (`@hozo/core`, `@hozo/media/audio`)
  shared practice cards, interactive `AudioPractice`, session UI, static
  article widget (`packages/learning-ui`), standalone Storybook and 30 Chromium
  interaction/axe checks (including real browser `cue.wav` playback and
  deterministic mocked-adapter failure/interruption tests).
- Optional Python processing/generation service, called directly by the CLI
  and VS Code extension. CLI note import runs in-process. (Express removed.)
- VS Code extension for selection/code creation and file generation.
- Tauri desktop with settings, menus and React screens backed by Rust
  AnkiConnect commands.
- Vitest suites for shared/CLI; workspace build/type/lint/format checks.

## Milestone 1: compatible exchange

- [x] Reproducible mise-based development setup and current documentation.
- [x] Import the JSON produced by CLI export without losing field names or values.
- [x] Specify note-content guarantees, unsupported data and existing-model checks.
- [x] Test custom fields, empty values, HTML, Cloze text, tags and invalid models.
- [x] Define a versioned archive covering models, card/deck membership and media
      ([format](docs/reference/exchange-archive.md)), exported from AnkiConnect
      with `export --format archive`.
- [x] Preview an archive import plan (`note import <file>.zip --preview`):
      model/media conflicts, decks, new notes, card moves and duplicates.
- [x] Apply an archive import plan to Anki (`note import <file>.zip`): models,
      decks, media without overwriting, new notes and card decks; stops at the
      first failed write without rollback. Not yet checked against a real Anki.
- [x] Add previewable update plans with [identity rules](docs/reference/exchange-archive.md#既存ノートの更新)
      (`note import <file>.zip --update`). Not yet checked against a real Anki.
- [x] Update existing notes from an edited JSON export, matched by `noteId`
      (`note import <file>.json --update`), CLI only. Not yet checked against a real Anki.
- [x] Find media that no note uses and move it to Anki's trash
      (`media check`, `media clean`). Compared with Anki's own check, but not
      yet used with a running Anki.
- [x] Undo an update of existing notes (`note undo`, and past updates on the
      desktop's Import screen), except notes edited since. Not yet checked against a real Anki.
- [x] Update existing notes from the desktop's Import screen. Not yet checked
      against a real Anki.
- [ ] Restore native model/media data only through verified capabilities.
- [x] Back up decks as native packages with scheduling and review history, also
      before an update, in the CLI and the desktop; [what they restore](docs/reference/deck-backup.md) was
      measured with Anki's engine, not yet through a running Anki.
- [x] Bring deleted notes back from a backup with scheduling and review history
      (`restore`, and the desktop's Decks screen); never imply content JSON provides this. Rewinding cards that
      still exist is not possible through Anki's import. Not yet checked through a
      running Anki.

## Milestone 2: content sessions, shared core and Hozo screens

Before the full migration, deliver a small content session using the
[content and learning design](docs/design/content-and-learning.md):

The [UI and authoring stages](docs/design/practice-ui-and-authoring.md) cover
shared practice cards, Markdown authoring, static sessions, MDX article
embedding, and browser `AudioPractice` UI/adapter (implemented), followed by
Tauri local lesson loading (implemented) and Native device validation (planned).

- [x] Specify stable package/item/activity identities and revisioned content.
- [x] Validate self-authored question and audio fixtures with resolved media.
- [x] Document shared card boundaries, Storybook states and Markdown/MDX stages.
- [x] Upgrade Hozo dependencies together (now 0.7.0) and build shared plain cards
      in Storybook with verified theme/source compilation and HMR.
- [x] Define explicit Markdown authoring and a versioned rich-text contract;
      keep v1 plain text and raw Anki exchange unchanged.
- [x] Produce shared card display and APKG from the same Markdown lesson.
- [x] Generate an Anki APKG from approved lesson sources with stable identities,
      model and audio; exclude personal progress and private inputs in public mode.
- [x] Generate public Web data from the same approved source;
      exclude personal progress and private inputs from public output.
- [x] Verify first import, repeated import and updates after user edits/reviews
      with Anki 26.9.3's standard importer in a dedicated collection, including
      models and media. GUI playback and mobile import remain device checks.
- [x] Build a short static article widget with no account or application server.
- [x] Embed the same lesson and matching-revision APKG link in MDX articles.
- [x] Build shared `AudioPractice` UI and pluggable playback adapter
      (`@hozo/media/audio` 0.7.0 on Web) with wait timer, speed/wait controls,
      audio-first mode, cancellation guards, and real/mocked browser tests.
- [x] Add a [local Tauri audio session](docs/reference/desktop-practice.md) to load local private lessons and run
      offline playback, response wait, repeat and self-rating without Express.

These sessions do not require full review-history restoration or an independent
scheduler. The shared-core migration can use their fixtures and screen contracts:

- [x] Implement a portable Rust exchange core (`crates/ankiniki-core`) using the
      same compatibility fixtures: note-content JSON and archive v1, byte-identical
      to TypeScript.
- [x] Port import planning to the Rust core, compared with TypeScript on shared
      scenarios.
- [x] Preview an exchange archive import in the desktop with the Rust core; not
      yet checked against a real Anki.
- [x] Import and export an exchange archive from the desktop; not yet checked against a
      real Anki.
- [ ] Verify a minimal shared operation from CLI, Tauri and React Native.
- [x] Move the desktop's Rust AnkiConnect client into the shared core, behind
      the `anki-connect` feature.
- [ ] Share screens through Hozo; keep navigation and OS integration per platform.
- [ ] Validate Native behavior on devices and report reproducible Hozo bugs upstream.
- [ ] Verify audio interruption/recovery and the same session on React Native devices.
- [ ] Expose browser-needed pure Rust logic through WASM when required; keep
      Native storage and FFI outside the static widget.
- [x] Study new cards from the desktop, within the deck's daily limit; not yet
      checked against a real Anki.
- [x] Show desktop study cards as their Anki templates render them, with CSS and
      images, in the light or dark theme, and bring learning cards back within the
      session; not yet checked in the native window.
- [x] Play a card's audio and text-to-speech in the desktop's study screen; not
      yet checked against a real Anki.
- [x] Render MathJax in the desktop's study screen; not yet checked against a
      real Anki.
- [x] Search existing notes and edit their fields and tags in the desktop; not
      yet checked against a real Anki.

## Now: saying what you could not say

The owner uses this for two weeks before anything else is started (#242).

- [x] Lessons of sentences to say, read aloud by a voice of the device.
- [x] Cut a long MP3 recording into clips for a lesson
      (`content split-audio`), and draft the lesson with speech recognition on
      this computer (`content draft-audio`).
- [x] Send a lesson to Anki in one step, or study it on this computer. Not yet
      checked with a running Anki or in the native window.
- [x] Instructions for an AI: let the learner try first, then suggest at most
      three sentences to keep
      ([speaking-ai-instructions.md](docs/reference/speaking-ai-instructions.md)).
- [x] A short daily session: answer aloud in time, then listen and rate
      (`SpeakPractice`, local-only Web Speech adapter, and desktop
      [Practice](docs/reference/desktop-practice.md)). Checked with mocked Tauri
      commands and mocked local speech synthesis in Chromium; not yet checked in
      the native window.
- [ ] A weekly check without AI of whether the sentences are used.

## Milestone 3: independent learning

- [x] Render cards in the shared core without Anki, compared with Anki's engine.
- [x] Add a [local collection](docs/reference/local-collection.md) to the shared
      core: SQLite persistence, review events, FSRS and daily study queues, filled
      from exchange archives.
- [x] Study it in the desktop without Anki, and save a copy of it. Not yet checked
      in the native window.
- [ ] Edit local notes, and set deck options and scheduling parameters.
- [ ] Preserve the existing Anki workflows and distinguish content exchange,
      AnkiWeb sync and independent device sync.
- [ ] Add backup/transfer, then explicitly resolve multi-device conflicts.

## Later

AI integration improvements, recording/automatic speech assessment, broader card
rendering, optional server-backed Web access and collaboration. Static article
practice belongs to the earlier content milestone and does not require a server.

See [architecture](docs/design/local-first-architecture.md) and
[exchange contract](docs/design/anki-exchange.md) for decisions and validation gates.
