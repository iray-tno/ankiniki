# Shared practice cards

Hozo components for validated [content v1 / v2](../../docs/reference/content-package.md)
and [public Web bundles](../../docs/reference/web-widget.md), plus a standalone
Storybook. The package exports `CardBody`, `PracticeCard`, `SessionControls`,
`SessionSummary`, `PracticeSession`, `ArticlePracticeWidget` and their props as
TypeScript source for the host's Hozo integration to compile. Declaration files
are built into `dist/`.

## Run from the repository root

```sh
mise exec -- npm run build:packages
mise exec -- npm run storybook
```

Open http://127.0.0.1:6006. Use the theme toolbar to switch light/dark appearance.
The stories import the public package entry and the repository's original lesson
fixture. They work without Anki, Express or Tauri. `Audio*` stories show host-owned
status examples; they do not play audio, run timers or record answers.

```sh
mise exec -- npm run build:storybook
mise exec -- npm exec -- playwright install --no-shell chromium
mise exec -- npm run test:ui
```

The static catalog is generated under `dist/storybook/` in this package. Browser
tests run the stories in Playwright's bundled Chromium using its new headless
mode, including interaction checks and axe accessibility checks configured to fail
on violations. On Linux, add `--with-deps` to the browser installation command.
Run browser installation again when the locked Playwright version changes.

Root `build` includes declarations and the static Storybook. Root `type-check`
includes this package, its stories and configuration. Root `test` and `ci` include
the browser tests, so install Chromium before running either locally. `setup`
builds/type-checks the package but does not download browsers or run tests.

## Component contract

```tsx
import { PracticeCard } from '@ankiniki/learning-ui';

<PracticeCard
  content={lesson}
  item={lesson.items[0]}
  activityId={lesson.items[0].activities[0].activityId}
  appearance='light'
  onOpenSource={url => host.openExternal(url)}
/>;
```

The host validates the lesson and selects an activity that belongs to the item.
The card supports both v1 plain-text items and v2 explicit `plain` / `markdown`
items, provenance, and optional license/source information. For `plain` text,
HTML and Markdown syntax remain literal, whitespace is preserved, and long words
wrap. For v2 `markdown`, `CardBody` renders the constrained subset (paragraphs,
line breaks, strong, emphasis, ordered/unordered lists, `http(s)` links, inline
code, and fenced code blocks) using Hozo primitives without raw HTML execution.
The card owns answer visibility, which resets when package, revision, item or
activity changes. Multiple cards keep independent state. The button retains
focus while toggling with mouse, Enter or Space.

`appearance` selects light/dark colors; the host owns its theme preference.
`audio` accepts a host-owned React node for playback/status UI. `onOpenSource`
receives the source URL and Markdown link URLs without opening or fetching them
inside the component. Without the callback, `sourceUrl` is displayed as text and
Markdown links render as external `Link` primitives.

A consumer must run Hozo over the exported source. Configure `@hozo/vite` (before
React), `@hozo/storybook`, or the corresponding host integration. Until this
package publishes a Hozo v2 manifest (`hozo manifest --sources ... --compiled-by-consumer`),
a consumer can add `@ankiniki/learning-ui` to `content.packages`; note that from
Hozo 0.5+, an explicit `content.packages` list is a source-scanning override that
disables automatic manifest capture for installed packages, so retain any other
source packages the host needs. The package's
`theme.css` is a Tailwind token input for Hozo's `css` option; do not import it
directly into a browser without a Tailwind pipeline. A host with its own theme
must supply the same semantic color tokens, or adapt the palette in a later
integration. Hozo emits its own preflight and compiled stylesheets.

## Verification and limits

The 22 browser stories check v1 literal text/whitespace, question/answer/explanation,
Enter/Space and focus, item/revision/activity reset, independent cards, host
source callbacks, a 280px card with long content, actual dark colors, six audio
presentation states, v2 Markdown rendering (code blocks, emphasis, lists, host
link callbacks, escaped HTML/Anki bracket code examples, 280px dark code scroll,
explicit v2 plain items), and `ArticlePracticeWidget` sessions (full progression,
self-rating summary, retry missed items, two independent widgets on one page,
graceful fallback when browser storage is unavailable, matching-revision `.apkg`
links, and 280px dark layout). Browser axe checks supplement these checks; they
do not establish screen-reader or Native device behavior.

Local development HMR was verified by changing a text-size class from 18px to
20px and restoring it, without reload or losing the revealed answer. Hozo emits
some dynamic-class diagnostics for conditional card/button styles and uses its
project-wide candidate CSS for those literal classes; browser layout and theme
checks exercise that path.

This package does not yet implement audio playback (`AudioPractice`), persistent
SRS scheduling, Anki template rendering or a Native app. The desktop's existing
Anki-backed study screen is unchanged. See
[the implementation stages](../../docs/design/practice-ui-and-authoring.md).
