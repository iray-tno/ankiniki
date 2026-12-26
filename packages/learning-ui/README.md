# Shared practice cards

Hozo components for validated [content v1 / v2](../../docs/reference/content-package.md)
and [public Web bundles](../../docs/reference/web-widget.md), plus a standalone
Storybook. The package exports `CardBody`, `PracticeCard`, `AudioPractice`,
`SpeakPractice`, `createBrowserSpeechAdapter`, `useHozoAudioAdapter`,
`SessionControls`, `SessionSummary`, `PracticeSession`,
`ArticlePracticeWidget` and their props as TypeScript source for the host's
Hozo integration to compile. Declaration files are built into `dist/`.

## Run from the repository root

```sh
mise exec -- npm run build:packages
mise exec -- npm run storybook
```

Open http://127.0.0.1:6006. Use the theme toolbar to switch light/dark appearance.
The stories import the public package entry and the repository's original lesson
fixture. They work without Anki, Express or Tauri. `PracticeCard` `Audio*`
stories show static host-slot presentation examples; `AudioPractice` stories
separate real Chromium `@hozo/media/audio` playback (`cue.wav`) from
deterministic mocked-adapter checks.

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

The 37 browser stories check:

- `PracticeCard` (18 stories): v1 literal text/whitespace, question/answer/explanation,
  Enter/Space and focus, item/revision/activity reset, independent cards, host
  source callbacks, a 280px card with long content, actual dark colors, six static
  audio presentation states, and v2 Markdown rendering (code blocks, emphasis,
  lists, host link callbacks, escaped HTML/Anki bracket code examples, 280px dark
  code scroll, explicit v2 plain items).
- `ArticlePracticeWidget` (5 stories): full progression, self-rating summary,
  retry missed items, two independent widgets on one page, graceful fallback when
  browser storage is unavailable, matching-revision `.apkg` links, speaking
  aloud prompt cue, and 280px dark layout.
- `AudioPractice` (8 stories):
  - **Real browser playback (2 stories)** using `@hozo/media/audio` 0.7.0 and the
    checked-in `cue.wav` fixture: actual `<audio>` playback at `1.5x`, observed
    completion into response wait and answer reveal, stop-during-replay, and real
    corrupted-source load failure followed by retry recovery. Note that
    `vitest.config.ts` passes `--autoplay-policy=no-user-gesture-required` for
    Chromium because `storybook/test` dispatches synthetic clicks
    (`isTrusted: false`).
  - **Mocked audio adapter (6 stories)**: full lifecycle with optional model
    audio and item switching (including keyboard/focus), autoplay-denial recovery,
    OS interruption and stale-event rejection, stop-during-wait and audio-first
    prompt hiding, missing-asset / unsupported-format pre-flight errors, and
    280px dark layout.
- `SpeakPractice` (6 stories, mocked speech adapter and deterministic timers):
  daily timed countdown into automatic Markdown-stripped TTS and item
  progression, early in-time answer with keyboard activation and retry-aloud,
  stop-during-countdown and interruption with stale-event isolation,
  autoplay-blocked / missing-local-voice fallbacks without blocking rating,
  unlimited (`0s`) wait and speed adjustment, and 280px dark layout.

Browser axe checks supplement these checks; they do not establish screen-reader
behavior, physical-speaker output, real OS TTS voice availability, Tauri native
window behavior, or React Native `expo-audio` / OS audio-session behavior.

Local development HMR was verified by changing a text-size class from 18px to
20px and restoring it, without reload or losing the revealed answer. Hozo emits
some dynamic-class diagnostics for conditional card/button styles and uses its
project-wide candidate CSS for those literal classes; browser layout and theme
checks exercise that path.

This package uses `@hozo/media@0.7.0` (`@hozo/media/audio`) for its default Web
and Tauri playback adapter without pulling `react-native` or `expo-audio` into
Web builds. React Native hosts still require Expo modules + `expo-audio` plus
host-owned audio-session, silent-switch, and interruption policies verified on
real devices. [Desktop practice](../../docs/reference/desktop-practice.md)
uses `initialAttempts` and `onRated` with `storage={null}` to resume and save
through Tauri. Persistent SRS scheduling, Anki template rendering and a Native
app remain future work. The
desktop's existing Anki-backed study screen is unchanged. See
[the implementation stages](../../docs/design/practice-ui-and-authoring.md).
