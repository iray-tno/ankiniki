import { describe, expect, it } from 'vitest';
import {
  ContentAuthoringError,
  parseLessonMarkdown,
} from '../content-authoring';

const validLesson = `---
packageId: ankiniki.example.markdown-practice
revision: 1
title: Markdown lesson fixture
visibility: public
license: MIT
assets:
  - assetId: practice-cue
    path: audio/cue.wav
    visibility: public
    license: MIT
---

## item: binary-search-mid

\`\`\`meta
sourceUrl: https://example.org/binary-search
activities:
  - activityId: recall
    kind: recall
\`\`\`

### Prompt

Why prefer \`left + Math.floor((right - left) / 2)\` over \`(left + right) / 2\`?

\`\`\`ts
  const mid = left + Math.floor((right - left) / 2);
\`\`\`

### Answer

To avoid **integer overflow** on fixed-width integers.

- Works in C++, Rust, and Java
- Keeps \`mid\` within \`[left, right]\`

### Explanation

See [Binary Search](https://example.org/binary-search) for details.

## item: english-greeting

\`\`\`meta
bodyFormat: plain
activities:
  - activityId: spoken-response
    kind: audio-response
    promptAudioId: practice-cue
    responseSeconds: 3
\`\`\`

### Prompt

  **plain text** stays literal  

### Answer

Good morning.
`;

describe('Markdown lesson authoring parser', () => {
  it('parses explicit IDs, assets, markdown items and plain items', () => {
    const parsed = parseLessonMarkdown(validLesson, {
      filePath: 'lesson.md',
    });
    expect(parsed.packageId).toBe('ankiniki.example.markdown-practice');
    expect(parsed.revision).toBe(1);
    expect(parsed.visibility).toBe('public');
    expect(parsed.license).toBe('MIT');
    expect(parsed.assets).toHaveLength(1);
    expect(parsed.assets[0]).toMatchObject({
      assetId: 'practice-cue',
      kind: 'audio',
      path: 'audio/cue.wav',
      visibility: 'public',
      license: 'MIT',
    });
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toMatchObject({
      itemId: 'binary-search-mid',
      sourceUrl: 'https://example.org/binary-search',
      prompt: { format: 'markdown' },
      answer: { format: 'markdown' },
      explanation: { format: 'markdown' },
      activities: [{ activityId: 'recall', kind: 'recall' }],
    });
    expect(parsed.items[1]).toMatchObject({
      itemId: 'english-greeting',
      prompt: { format: 'plain', text: '  **plain text** stays literal  ' },
      answer: { format: 'plain', text: 'Good morning.' },
      activities: [
        {
          activityId: 'spoken-response',
          kind: 'audio-response',
          promptAudioId: 'practice-cue',
          responseSeconds: 3,
        },
      ],
    });
  });

  it('ignores ## and ### headings inside fenced code blocks', () => {
    const source = `---
packageId: ankiniki.example.fences
revision: 1
title: Fenced headings
visibility: private
---

## item: markdown-sample

\`\`\`meta
activities:
  - activityId: recall
    kind: recall
\`\`\`

### Prompt

\`\`\`md
## item: not-an-item
### Answer
\`\`\`

### Answer

Rendered safely inside a fenced code block.
`;
    const parsed = parseLessonMarkdown(source);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].prompt.text).toContain('## item: not-an-item');
    expect(parsed.items[0].prompt.text).toContain('### Answer');
  });

  it('reports exact file and line diagnostics for invalid authoring input', () => {
    const withHtml = validLesson.replace(
      'To avoid **integer overflow** on fixed-width integers.',
      '<div>unsafe html</div>'
    );
    const expectedLine =
      withHtml.split('\n').findIndex(line => line.includes('<div>')) + 1;
    let caught: unknown;
    try {
      parseLessonMarkdown(withHtml, { filePath: 'lessons/demo.md' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ContentAuthoringError);
    expect((caught as ContentAuthoringError).line).toBe(expectedLine);
    expect((caught as ContentAuthoringError).message).toContain(
      `lessons/demo.md:${expectedLine}:`
    );
    expect((caught as ContentAuthoringError).message).toContain('Raw HTML');
  });

  it.each([
    [
      'missing explicit item ID heading',
      validLesson.replace('## item: binary-search-mid', '## Binary search'),
      '## item: <itemId>',
    ],
    [
      'duplicate item ID',
      validLesson.replace(
        '## item: english-greeting',
        '## item: binary-search-mid'
      ),
      'Duplicate item ID',
    ],
    [
      'unknown audio asset',
      validLesson.replace(
        'promptAudioId: practice-cue',
        'promptAudioId: missing'
      ),
      'Unknown audio asset: missing',
    ],
    [
      'unknown frontmatter field',
      validLesson.replace('revision: 1', 'revision: 1\nreviewEvents: []'),
      'Unknown metadata field "reviewEvents"',
    ],
    [
      'missing public package license',
      validLesson.replace('license: MIT\nassets:', 'assets:'),
      'explicit license',
    ],
    [
      'missing Answer section',
      validLesson.replace('### Answer\n\nGood morning.', ''),
      'missing required section "### Answer"',
    ],
    [
      'unsafe sourceUrl',
      validLesson.replace(
        'sourceUrl: https://example.org/binary-search',
        'sourceUrl: javascript:alert(1)'
      ),
      'http:// or https://',
    ],
  ])('rejects %s', (_name, input, expected) => {
    expect(() => parseLessonMarkdown(input, { filePath: 'bad.md' })).toThrow(
      expected
    );
  });
});
