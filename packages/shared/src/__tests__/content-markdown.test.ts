import { describe, expect, it } from 'vitest';
import {
  ContentMarkdownError,
  parseContentMarkdown,
} from '../content-markdown';

describe('lesson Markdown subset parser', () => {
  it('parses paragraphs, emphasis, inline code, links, lists and fenced code', () => {
    const source = [
      'Use **binary search** with *sorted* input and `O(log n)` time.',
      'See [Algorithm Guide](https://example.org/algo) when `left < right`.',
      '',
      '- First **point** with `inline()`',
      '- Second *point*',
      '',
      '1. Check bounds',
      '2. Return index',
      '',
      '```ts',
      '  const mid = left + Math.floor((right - left) / 2);',
      '  // <div>literal HTML inside code</div>',
      '  // [sound:literal.wav]',
      '```',
    ].join('\n');

    expect(parseContentMarkdown(source)).toEqual([
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: 'Use ' },
          {
            type: 'strong',
            children: [{ type: 'text', value: 'binary search' }],
          },
          { type: 'text', value: ' with ' },
          { type: 'emphasis', children: [{ type: 'text', value: 'sorted' }] },
          { type: 'text', value: ' input and ' },
          { type: 'code', value: 'O(log n)' },
          { type: 'text', value: ' time.' },
          { type: 'lineBreak' },
          { type: 'text', value: 'See ' },
          {
            type: 'link',
            label: [{ type: 'text', value: 'Algorithm Guide' }],
            href: 'https://example.org/algo',
          },
          { type: 'text', value: ' when ' },
          { type: 'code', value: 'left < right' },
          { type: 'text', value: '.' },
        ],
      },
      {
        type: 'list',
        ordered: false,
        items: [
          [
            { type: 'text', value: 'First ' },
            { type: 'strong', children: [{ type: 'text', value: 'point' }] },
            { type: 'text', value: ' with ' },
            { type: 'code', value: 'inline()' },
          ],
          [
            { type: 'text', value: 'Second ' },
            { type: 'emphasis', children: [{ type: 'text', value: 'point' }] },
          ],
        ],
      },
      {
        type: 'list',
        ordered: true,
        items: [
          [{ type: 'text', value: 'Check bounds' }],
          [{ type: 'text', value: 'Return index' }],
        ],
      },
      {
        type: 'codeBlock',
        language: 'ts',
        code: [
          '  const mid = left + Math.floor((right - left) / 2);',
          '  // <div>literal HTML inside code</div>',
          '  // [sound:literal.wav]',
        ].join('\n'),
      },
    ]);
  });

  it('keeps comparison operators, escaped characters, Anki bracket text and code whitespace', () => {
    const blocks = parseContentMarkdown(
      'Check a < b and 2 * 3 = 6 and [sound:note.wav] and \\*literal\\*.\n\n```html\n  <script>alert("x")</script>\n\n    indented  \n```'
    );
    expect(blocks[0]).toEqual({
      type: 'paragraph',
      children: [
        {
          type: 'text',
          value:
            'Check a < b and 2 * 3 = 6 and [sound:note.wav] and *literal*.',
        },
      ],
    });
    expect(blocks[1]).toEqual({
      type: 'codeBlock',
      language: 'html',
      code: '  <script>alert("x")</script>\n\n    indented  ',
    });
  });

  it('supports 4-backtick fences containing triple backticks', () => {
    const blocks = parseContentMarkdown(
      '````md\n```ts\nconst x = 1;\n```\n````'
    );
    expect(blocks).toEqual([
      {
        type: 'codeBlock',
        language: 'md',
        code: '```ts\nconst x = 1;\n```',
      },
    ]);
  });

  it.each([
    ['raw HTML tag', '<div>unsafe</div>', 'Raw HTML'],
    ['inline HTML tag', 'Hello <script>alert(1)</script>', 'Raw HTML'],
    ['HTML comment', '<!-- comment -->', 'Raw HTML'],
    ['image syntax', '![diagram](https://example.org/a.png)', 'Images'],
    ['heading inside body', '# Nested heading', 'Headings'],
    ['blockquote', '> quoted', 'Blockquotes'],
    ['horizontal rule', '---', 'Horizontal rules'],
    ['table', '| a | b |\n| --- | --- |\n| 1 | 2 |', 'Tables'],
    ['task list', '- [ ] todo', 'Task lists'],
    ['nested list', '- top\n  - nested', 'Nested lists'],
    ['math block', '$$\nx^2\n$$', 'Math blocks'],
    ['tilde fence', '~~~ts\nconst x = 1;\n~~~', 'Unsupported code fence'],
    ['unclosed fence', '```ts\nconst x = 1;', 'Unclosed fenced code block'],
    ['unclosed inline code', 'Use `unclosed here', 'Unclosed inline code'],
    ['javascript link', '[click](javascript:alert(1))', 'http:// or https://'],
    ['relative link', '[local](./other.md)', 'http:// or https://'],
    ['empty link label', '[ ](https://example.org)', 'Link label'],
    ['blank body', '  \n\t\n ', 'non-whitespace'],
  ])('rejects %s with line diagnostics', (_name, input, expected) => {
    let caught: unknown;
    try {
      parseContentMarkdown(input, { startLine: 10, filePath: 'lesson.md' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ContentMarkdownError);
    expect((caught as ContentMarkdownError).message).toContain('lesson.md:');
    expect((caught as ContentMarkdownError).message).toContain(expected);
    expect((caught as ContentMarkdownError).line).toBeGreaterThanOrEqual(10);
  });
});
