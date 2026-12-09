# Repository instructions

Read DEVELOPMENT.md and docs/developer/environment.md before changing code.

- Run every Node/npm command and Git commit through `mise exec --`.
- Build shared before its consumers. Use the root scripts for ordered builds,
  TypeScript checking and the implemented Vitest suites.
- The current desktop host is Tauri, not Electron. Mobile and an independent
  collection are not implemented. Do not describe planned features as complete.
- Prioritize Anki-compatible exchange before introducing independent storage
  or scheduling. See docs/design/anki-exchange.md and the architecture proposal.
- Preserve raw fields in the exchange path. Keep authoring transformations
  separate, and test fidelity with fixtures and mocked Anki operations.
- Keep lesson sources separate from personal progress. Use self-authored public
  fixtures; private lesson text/media and local profiles stay outside this repo.
  See docs/design/content-and-learning.md for audio and static Web session plans.
- Track work in Issues and focused PRs. Branches use
  `<agent>/issue-<number>_<topic>` (for example `codex/issue-<number>_<topic>`
  or `agy/issue-<number>_<topic>`); commit/PR titles use `#<issue> <description>`.
- Stacked PRs use `gh stack` (see `Stacked pull requests` below). Work only on
  your own branches/stack, and do not merge without an explicit request.
- Reproduce Hozo failures and search/open Issues in iray-tno/hozo. Avoid local
  framework forks and speculative upstream bug reports.
- Stage explicit paths. The root temp/ directory is ignored and must not be
  uploaded or quoted in Issues/PRs. Keep local configuration and generated output
  out of commits.
- Attribute work truthfully if including attribution. Do not add another
  assistant's name solely to match an old template.

## Stacked pull requests

Use the GitHub CLI extension **`github/gh-stack`** (`gh stack`) for dependent
PRs, rather than maintaining a chain of base branches by hand. An independent
single PR does not need an artificial stack.

Before stack operations, read the bundled official
[gh-stack skill](.agents/skills/gh-stack/SKILL.md) and the references it selects
for your task. CLI procedures and recovery belong there, not in this file.
The installed command's `--help` is authoritative for flags; the pinned source
and update policy are in [UPSTREAM.md](.agents/skills/gh-stack/UPSTREAM.md).

Ankiniki's rules still apply alongside the skill:

- Inspect the worktree, stack and affected PRs before mutations. Work only on
  your own branches/stack; another agent's clean worktree is not permission to
  rebase it. Do not stage unrelated changes, prune branches or unstack/rebuild
  existing stacks merely because a recovery example suggests it.
- Keep the `#<issue> <description>` title, actual validation/limitations notes,
  and your own `taken:<your name>` label on **every layer**. Verify each
  submitted PR's diff, base, labels and current-head checks; state dependencies
  and merge order in its body.
- Recheck completed parent CI before the next layer; repair known failures
  rather than propagating them. CI waiting alone does not require a draft:
  review can start while CI runs. `gh stack submit --auto` creates new PRs as
  drafts, so open them for review: use `gh stack submit --auto --open` when no
  layer is an intentional draft, otherwise `gh pr ready <number>` on the new
  PRs only (`--open` also marks existing PRs ready). Submission must not clear
  an intentional draft.
- Skill merge examples are not authorization: do not merge a stack, merge
  individual PRs or enable auto-merge without the user's explicit approval.

## Agent ownership

Several agents may work in this repository at once through the same GitHub
account, so an assignee cannot show which agent owns the work. Use a `taken`
label on both Issues and PRs instead.

- **Your name** is `<agent>-<n>` (for example `codex-1`, `claude-1`, `claude-2`,
  or `agy-1`) and is given by whoever started you. Do not pick a number
  yourself, because two agents choosing at the same time could pick the same
  one. If you were given no name, ask before claiming work.
- **Label names contain no spaces:** `taken:codex-1`, `taken:claude-1`,
  `taken:agy-1`. Reuse `taken:<your name>` if it already exists; do not create a
  spaced alternative. If only a legacy spaced spelling exists, report it for
  normalization rather than creating a duplicate or changing another agent's
  identity yourself. Otherwise create `taken:<your name>` with color `#5319e7`
  and description `Being worked on by <your name>`.

### Taking an issue

- **Before starting**, check the Issue for any `taken:<agent>-<n>` label. If
  another agent already owns it, leave it alone or ask whoever started you.
- **When starting**, add your `taken:<your name>` label and leave a one-line
  comment with who took it, the branch, and a session link if you have one.
- **When stopping without a fix**, remove your label and comment why so the
  Issue is free again. A PR containing `Fixes #<number>` closes the Issue and
  ends the claim with it; no separate cleanup is needed.

### Owning a pull request

- Add your `taken:<your name>` label to **every PR you create**, including
  standalone fixes/docs without an Issue and every PR in a stack. An Issue's
  label is not automatically inherited by its PRs, and `gh stack submit` does
  not replace this step. Use
  `gh pr edit <number> --add-label "taken:<your name>"` (or pass `--label` at
  creation) and verify the resulting labels after creation.
- Keep the PR's `taken` label after merge or closure as authorship/ownership
  history. An Issue's label is an active work claim; a closed PR's label is not.
  Change another agent's ownership only after an explicit handoff, not merely
  because you reviewed or rebased their work.
