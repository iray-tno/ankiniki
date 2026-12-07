# Static article and MDX embedding examples

These examples show how a trusted site repository embeds an Ankiniki practice
widget alongside a matching-revision Anki `.apkg` download generated from the
same approved lesson source, without any account, backend server, or Anki
installation.

## 1. Build public Web data and matching `.apkg`

Run from the Ankiniki repository root:

```sh
mise exec -- npm run build:packages
mise exec -- node apps/cli/dist/index.js content export-web \
  docs/examples/content/markdown-practice/content.json \
  temp/web-article-demo \
  --modified-at 2026-10-15T12:00:00Z \
  --force
```

This creates:

- `temp/web-article-demo/lesson.json` (`ankiniki-web-bundle` v1)
- `temp/web-article-demo/ankiniki.example.markdown-practice.apkg` (exact same `revision` and `modifiedAt`)
- `temp/web-article-demo/audio/cue.wav` (verified public audio asset)

## 2. Files in this directory

- `article.mdx`: Example MDX article embedding two independent
  `ArticlePracticeWidget` instances from exported `lesson.json` bundles alongside
  plain Markdown prose and `.apkg` download links. MDX is compiled by the
  trusted site repository at build time; Ankiniki never executes arbitrary
  user-supplied MDX.
- `index.html`: Static HTML progressive-enhancement example showing how article
  prose and matching-revision `.apkg` download links stay readable with
  JavaScript disabled while mounting only the interactive practice widgets when
  JavaScript runs.

See [the Web widget reference](../../reference/web-widget.md) for host setup,
storage isolation, and current limitations.
