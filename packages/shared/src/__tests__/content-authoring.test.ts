import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ContentAuthoringError,
  parseLessonMarkdown,
} from '../content-authoring';
import {
  CONTENT_FORMAT,
  CONTENT_FORMAT_VERSION_V2,
  ContentPackageV2Schema,
} from '../content-package';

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

describe('lessons of sentences to say', () => {
  const lesson = (frontmatter: string, body: string) => `---
packageId: demo.speaking
revision: 1
title: Speaking
visibility: private
${frontmatter}---

## item: first

${body}
### Prompt

言いたいこと

### Answer

Say it.
`;

  it('gives items without their own practice the one of the lesson', () => {
    const activities = (frontmatter: string, body = '') =>
      parseLessonMarkdown(lesson(frontmatter, body)).items[0].activities;
    const speak = {
      activityId: 'speak',
      kind: 'speak',
      lang: 'en-US',
      responseSeconds: 5,
    };
    expect(activities('speak: en-US\n')).toEqual([speak]);
    expect(activities('speak: en-GB\nresponseSeconds: 2.5\n')).toEqual([
      { ...speak, lang: 'en-GB', responseSeconds: 2.5 },
    ]);
    // A meta block may still set other things, or another practice.
    const meta = (lines: string) => `\`\`\`meta\n${lines}\n\`\`\`\n`;
    expect(activities('speak: en-US\n', meta('bodyFormat: plain'))).toEqual([
      speak,
    ]);
    const recall = 'activities:\n  - activityId: recall\n    kind: recall';
    expect(activities('speak: en-US\n', meta(recall))).toEqual([
      { activityId: 'recall', kind: 'recall' },
    ]);
    const explicit =
      'activities:\n  - activityId: say\n    kind: speak\n    lang: fr-FR\n    responseSeconds: 0';
    expect(activities('', meta(explicit))).toEqual([
      { activityId: 'say', kind: 'speak', lang: 'fr-FR', responseSeconds: 0 },
    ]);
  });

  it('points at the line of a mistake', () => {
    const line = (frontmatter: string, body = '') => {
      try {
        parseLessonMarkdown(lesson(frontmatter, body));
      } catch (error) {
        return (error as ContentAuthoringError).line;
      }
      throw new Error('accepted');
    };
    // Without a region no voice can be chosen.
    expect(line('speak: en\n')).toBe(6);
    expect(line('speak: en-US\nresponseSeconds: soon\n')).toBe(7);
    expect(line('responseSeconds: 5\n')).toBe(6);
    // Without a default, every item has to say how it is practised.
    expect(line('')).toBe(11);
  });

  it('validates the documented AI speaking instructions lesson.md example', () => {
    const doc = readFileSync(
      new URL(
        '../../../../docs/reference/speaking-ai-instructions.md',
        import.meta.url
      ),
      'utf8'
    );
    const match = doc.match(
      /<!-- speaking-ai-example:start -->[\s\S]*?```markdown\r?\n([\s\S]*?)\r?\n```[\s\S]*?<!-- speaking-ai-example:end -->/
    );
    expect(match).not.toBeNull();

    const parsed = parseLessonMarkdown(match![1], {
      filePath: 'docs/reference/speaking-ai-instructions.md',
    });
    expect(parsed.items.length).toBeGreaterThan(0);
    expect(parsed.items.length).toBeLessThanOrEqual(3);
    expect(parsed.assets).toEqual([]);

    const validated = ContentPackageV2Schema.parse({
      format: CONTENT_FORMAT,
      formatVersion: CONTENT_FORMAT_VERSION_V2,
      packageId: parsed.packageId,
      revision: parsed.revision,
      title: parsed.title,
      visibility: parsed.visibility,
      ...(parsed.license ? { license: parsed.license } : {}),
      items: parsed.items,
      assets: [],
    });

    expect(validated.items.map(item => item.itemId)).toEqual([
      'say-last-part-again',
      'double-check-after-meeting',
    ]);
    for (const item of validated.items) {
      expect(item.activities).toEqual([
        {
          activityId: 'speak',
          kind: 'speak',
          lang: 'en-US',
          responseSeconds: 5,
        },
      ]);
      expect(item.explanation?.text).toContain('最初の言い方：');
    }
  });
});
