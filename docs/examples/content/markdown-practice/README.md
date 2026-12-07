# Self-authored Markdown lesson fixture

This directory contains original public fixture content authored in Markdown
(`lesson.md`), its compiled v2 manifest (`content.json`), and a short
synthesized audio cue (`audio/cue.wav`, copied from `../basic-practice/audio/cue.wav`,
not spoken pronunciation).

Build, validate, and export from the repository root:

```sh
mise exec -- npm run build:packages
mise exec -- node apps/cli/dist/index.js content build docs/examples/content/markdown-practice/lesson.md docs/examples/content/markdown-practice/content.json --public --force --json
mise exec -- node apps/cli/dist/index.js content validate docs/examples/content/markdown-practice/content.json --public --json
mise exec -- node apps/cli/dist/index.js content export docs/examples/content/markdown-practice/content.json practice.apkg --modified-at 2026-10-15T12:00:00Z --public --json
```
