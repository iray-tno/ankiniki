# Self-authored speaking lesson fixture

Original public examples of sentences to say aloud: a situation, what to say, and
why the first attempt was not right. The frontmatter (`speak: en-US`) sets the
practice for every item, so items need no `meta` block. There are no audio files;
a voice of the device reads the answer. See
[AI speaking instructions](../../../reference/speaking-ai-instructions.md) for
copy-pasteable prompts that let the learner try first and suggest at most three
items in this format.

Build, validate, and export from the repository root:

```sh
mise exec -- npm run build:packages
mise exec -- node apps/cli/dist/index.js content build docs/examples/content/speaking/lesson.md docs/examples/content/speaking/content.json --public --force --json
mise exec -- node apps/cli/dist/index.js content validate docs/examples/content/speaking/content.json --public --json
mise exec -- node apps/cli/dist/index.js content export docs/examples/content/speaking/content.json speaking.apkg --modified-at 2026-12-24T12:00:00Z --public --json
```
