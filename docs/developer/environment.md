# Development environment

Use mise for all Node.js and npm commands. The repository pins Node.js and npm
in `mise.toml`; local development and GitHub Actions use the same versions.

```sh
mise trust
mise install
mise exec -- npm run setup
```

`setup` installs the lockfile dependencies with `npm ci`, builds shared code
before its consumers, compiles the VS Code extension, builds the Tauri frontend
and type-checks the TypeScript workspaces. It works in PowerShell as well as
Unix shells, and does not automatically rewrite source files.

## Verification

```sh
mise exec -- npm run build
mise exec -- npm run type-check
mise exec -- npm exec -- playwright install --no-shell chromium
mise exec -- npm test
mise exec -- npm run check
mise exec -- npm run ci
mise exec -- npm run test:exchange
mise exec -- npm run test:content
```

The root test command runs the implemented Vitest suites in shared, learning
and CLI, plus the learning UI's Storybook tests in bundled Chromium. Install the
browser before running root `test`, `test:ui` or `ci`; on Linux add `--with-deps`
to the installation command. It uses Chromium's new headless mode, so no separate
headless shell is needed. The extension has no runnable test harness yet; its TypeScript
compilation is checked by the build. Desktop frontend compilation is included,
but native Tauri packaging is a separate operation. The Rust host is not part of
the npm scripts; CI runs `cargo fmt --check` and `cargo test` in
`apps/desktop/src-tauri` on Ubuntu and Windows. Locally, run them there after
building the desktop frontend (for example `cargo test -j 1` to limit CPU use).

The portable Rust core in `crates/ankiniki-core` is a separate crate with its own
lockfile and CI job. It needs no frontend build or system libraries: run
`mise exec -- cargo fmt --check` and `mise exec -- cargo test --locked` there,
and the tests again with `--all-features` for the AnkiConnect client.

After building the desktop, `mise exec -- npm run test:desktop` runs the
production renderer in Chromium with the app's CSP and mocked Tauri commands.
It covers audio playback, resume, review, storage failures and previewing,
importing and exporting an archive. Full `ci`
includes this check. See [desktop practice](../reference/desktop-practice.md)
for the separate native checks.

`test:exchange` runs the built CLI against an isolated Anki stub. It checks
export, native-field preview/import and failure exit codes, and that neither
command contacts the optional ML service. Build packages first when running this check separately.
The full `ci` command includes it. No real Anki collection is used.

`test:content` checks the built offline lesson-to-APKG command, reproducible
output, JSON results and rejected inputs on Ubuntu and Windows. Build packages
first when running it separately; `ci` includes it. The CLI uses Node.js 24.19's
built-in SQLite API. CI does not install Anki or Python for this feature. See
[the separate native Anki verification](content-apkg-verification.md) for its
tested scope and manual device checks.

## Development

Run the desktop application (Tauri talks to AnkiConnect directly; Express is
not needed):

```sh
mise exec -- npm run dev -w apps/desktop
```

For the standalone practice-card Storybook (no backend or Anki required):

```sh
mise exec -- npm run build:packages
mise exec -- npm run storybook
mise exec -- npm run build:storybook
mise exec -- npm run test:ui
```

The development catalog is at http://127.0.0.1:6006; static output is in
`packages/learning-ui/dist/storybook/`. Root `build` also builds the catalog,
while `setup` does not download Chromium. The browser CI job installs it
explicitly. See [component usage and limits](../../packages/learning-ui/README.md).

For a browser preview of the desktop frontend (layout only: Anki operations
need the Tauri host and show an error in a plain browser):

```sh
mise exec -- npm run dev:frontend -w apps/desktop
```

For the CLI:

```sh
mise exec -- npm run build -w packages/shared
mise exec -- npm run build -w apps/cli
mise exec -- node apps/cli/dist/index.js --help
```

Native desktop development additionally requires Rust and the OS dependencies
listed in [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/).
On Windows this includes the C++ build tools and WebView2. A successful frontend
build does not establish that the native app has been packaged successfully.

The optional Python service is only needed for its document-processing and
generation endpoints. Anki with AnkiConnect is needed for actual Anki operations,
but the automated tests use mocks and do not modify a real collection.

The desktop reads the AnkiConnect URL from its Settings screen
(default `http://localhost:8765`). Requests come from the Rust host, not the
webview, so AnkiConnect's `webCorsOriginList` does not need changes. Backend
CORS defaults still include the Vite and Tauri origins; override `CORS_ORIGIN`
with a comma-separated list for other trusted frontend origins.

## Git hooks and local work

Use `mise exec -- git commit ...` so hooks see the pinned runtime. Hooks format
and lint staged files. Full checks should also be run before opening a PR.

The root `temp/` directory is ignored by Git and formatting/lint tools. It is
for local scratch files, test logs and working notes; stage explicit file paths.

Set `ANKINIKI_CONFIG_PATH` to use a separate CLI configuration file for tests
or an alternate environment. Without it, the CLI uses its existing home-directory
configuration. A backend started automatically for `note generate` uses the
CLI's configured Anki URL and local backend port, and runs with the same Node executable selected by mise.
