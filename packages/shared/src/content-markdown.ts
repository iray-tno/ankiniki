export class ContentMarkdownError extends Error {
  readonly line: number;
  readonly filePath?: string;

  constructor(message: string, line: number, filePath?: string) {
    super(
      filePath ? `${filePath}:${line}: ${message}` : `Line ${line}: ${message}`
    );
    this.name = 'ContentMarkdownError';
    this.line = line;
    this.filePath = filePath;
  }
}

export interface ContentMarkdownParseOptions {
  startLine?: number;
  filePath?: string;
}

export type ContentInlineNode =
  | { type: 'text'; value: string }
  | { type: 'strong'; children: ContentInlineNode[] }
  | { type: 'emphasis'; children: ContentInlineNode[] }
  | { type: 'code'; value: string }
  | { type: 'link'; label: ContentInlineNode[]; href: string }
  | { type: 'lineBreak' };

export type ContentBlockNode =
  | { type: 'paragraph'; children: ContentInlineNode[] }
  | { type: 'list'; ordered: boolean; items: ContentInlineNode[][] }
  | { type: 'codeBlock'; language?: string; code: string };

const ESCAPABLE = new Set([
  '\\',
  '`',
  '*',
  '_',
  '[',
  ']',
  '(',
  ')',
  '<',
  '>',
  '#',
  '-',
  '!',
]);

const RAW_HTML_START = /^<(?:!--|\/?[a-zA-Z][a-zA-Z0-9-]*(?=[\s/>]))/;
const FENCE_OPEN = /^(`{3,})([a-zA-Z0-9_+#.-]*)[ \t]*$/;
const TILDE_FENCE = /^~{3,}/;
const HEADING_LINE = /^#{1,6}(?:[ \t]|$)/;
const BLOCKQUOTE_LINE = /^>/;
const HR_LINE = /^(?:-[ \t]*){3,}$|^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/;
const MATH_LINE = /^\$\$/;
const TABLE_SEPARATOR =
  /^\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/;
const TASK_LIST_LINE = /^[-*][ \t]+\[[ xX]\](?:[ \t]|$)/;
const NESTED_LIST_LINE = /^[ \t]+(?:[-*]|\d+\.)[ \t]+/;
const UNORDERED_LIST_LINE = /^[-*] (.+)$/;
const UNORDERED_EMPTY_LIST_LINE = /^[-*][ \t]*$/;
const ORDERED_LIST_LINE = /^\d+\. (.+)$/;
const ORDERED_EMPTY_LIST_LINE = /^\d+\.[ \t]*$/;

function isAllowedHref(href: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(href)) {
    return false;
  }
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function pushText(nodes: ContentInlineNode[], value: string) {
  if (!value) {
    return;
  }
  const previous = nodes[nodes.length - 1];
  if (previous && previous.type === 'text') {
    previous.value += value;
  } else {
    nodes.push({ type: 'text', value });
  }
}

function findClosingDelimiter(
  text: string,
  from: number,
  delimiter: '**' | '*'
): number {
  let index = from;
  while (index < text.length) {
    if (text[index] === '\\' && index + 1 < text.length) {
      index += 2;
      continue;
    }
    if (text[index] === '`') {
      let ticks = 0;
      while (index + ticks < text.length && text[index + ticks] === '`') {
        ticks++;
      }
      const close = text.indexOf('`'.repeat(ticks), index + ticks);
      if (close === -1) {
        return -1;
      }
      index = close + ticks;
      continue;
    }
    if (delimiter === '**') {
      if (
        text.startsWith('**', index) &&
        index > from &&
        !/\s/.test(text[index - 1])
      ) {
        return index;
      }
    } else if (
      text[index] === '*' &&
      !text.startsWith('**', index) &&
      index > from &&
      !/\s/.test(text[index - 1])
    ) {
      return index;
    }
    index++;
  }
  return -1;
}

function findLinkEnd(
  text: string,
  openBracket: number
): {
  closeBracket: number;
  closeParen: number;
} | null {
  let index = openBracket + 1;
  let depth = 0;
  let closeBracket = -1;
  while (index < text.length) {
    if (text[index] === '\\' && index + 1 < text.length) {
      index += 2;
      continue;
    }
    if (text[index] === '`') {
      let ticks = 0;
      while (index + ticks < text.length && text[index + ticks] === '`') {
        ticks++;
      }
      const close = text.indexOf('`'.repeat(ticks), index + ticks);
      if (close === -1) {
        return null;
      }
      index = close + ticks;
      continue;
    }
    if (text[index] === '[') {
      depth++;
    } else if (text[index] === ']') {
      if (depth === 0) {
        closeBracket = index;
        break;
      }
      depth--;
    }
    index++;
  }
  if (closeBracket === -1 || text[closeBracket + 1] !== '(') {
    return null;
  }
  let parenDepth = 0;
  let cursor = closeBracket + 2;
  while (cursor < text.length) {
    if (text[cursor] === '\\' && cursor + 1 < text.length) {
      cursor += 2;
      continue;
    }
    if (text[cursor] === '(') {
      parenDepth++;
    } else if (text[cursor] === ')') {
      if (parenDepth === 0) {
        return { closeBracket, closeParen: cursor };
      }
      parenDepth--;
    }
    cursor++;
  }
  return { closeBracket, closeParen: -1 };
}

interface InlineState {
  inStrong: boolean;
  inEmphasis: boolean;
  inLink: boolean;
}

function parseInline(
  text: string,
  line: number,
  filePath: string | undefined,
  state: InlineState = { inStrong: false, inEmphasis: false, inLink: false }
): ContentInlineNode[] {
  const nodes: ContentInlineNode[] = [];
  let index = 0;

  while (index < text.length) {
    const ch = text[index];

    if (
      ch === '\\' &&
      index + 1 < text.length &&
      ESCAPABLE.has(text[index + 1])
    ) {
      pushText(nodes, text[index + 1]);
      index += 2;
      continue;
    }

    if (ch === '`') {
      let ticks = 0;
      while (index + ticks < text.length && text[index + ticks] === '`') {
        ticks++;
      }
      const delimiter = '`'.repeat(ticks);
      const close = text.indexOf(delimiter, index + ticks);
      if (close === -1) {
        throw new ContentMarkdownError(
          'Unclosed inline code span',
          line,
          filePath
        );
      }
      let value = text.slice(index + ticks, close);
      if (
        ticks > 1 &&
        value.length >= 2 &&
        value.startsWith(' ') &&
        value.endsWith(' ') &&
        value.trim().length > 0
      ) {
        value = value.slice(1, -1);
      }
      if (value.length === 0) {
        throw new ContentMarkdownError(
          'Inline code span must not be empty',
          line,
          filePath
        );
      }
      nodes.push({ type: 'code', value });
      index = close + ticks;
      continue;
    }

    if (ch === '!' && text[index + 1] === '[') {
      throw new ContentMarkdownError(
        'Images are not supported in lesson Markdown',
        line,
        filePath
      );
    }

    if (ch === '<' && RAW_HTML_START.test(text.slice(index))) {
      throw new ContentMarkdownError(
        'Raw HTML is not supported in lesson Markdown; wrap HTML examples in code',
        line,
        filePath
      );
    }

    if (ch === '[') {
      const match = findLinkEnd(text, index);
      if (match) {
        if (match.closeParen === -1) {
          throw new ContentMarkdownError(
            'Unclosed link destination',
            line,
            filePath
          );
        }
        if (state.inLink) {
          throw new ContentMarkdownError(
            'Nested links are not supported in lesson Markdown',
            line,
            filePath
          );
        }
        const labelRaw = text.slice(index + 1, match.closeBracket);
        const href = text
          .slice(match.closeBracket + 2, match.closeParen)
          .trim();
        if (!labelRaw.trim()) {
          throw new ContentMarkdownError(
            'Link label must not be empty',
            line,
            filePath
          );
        }
        if (!isAllowedHref(href)) {
          throw new ContentMarkdownError(
            `Link URL must use http:// or https://: ${href}`,
            line,
            filePath
          );
        }
        const label = parseInline(labelRaw, line, filePath, {
          ...state,
          inLink: true,
        });
        nodes.push({ type: 'link', label, href });
        index = match.closeParen + 1;
        continue;
      }
    }

    if (
      text.startsWith('**', index) &&
      !state.inStrong &&
      index + 2 < text.length &&
      !/\s/.test(text[index + 2])
    ) {
      const close = findClosingDelimiter(text, index + 2, '**');
      if (close !== -1) {
        const inner = text.slice(index + 2, close);
        const children = parseInline(inner, line, filePath, {
          ...state,
          inStrong: true,
        });
        nodes.push({ type: 'strong', children });
        index = close + 2;
        continue;
      }
    }

    if (
      ch === '*' &&
      !text.startsWith('**', index) &&
      !state.inEmphasis &&
      index + 1 < text.length &&
      !/\s/.test(text[index + 1])
    ) {
      const close = findClosingDelimiter(text, index + 1, '*');
      if (close !== -1) {
        const inner = text.slice(index + 1, close);
        const children = parseInline(inner, line, filePath, {
          ...state,
          inEmphasis: true,
        });
        nodes.push({ type: 'emphasis', children });
        index = close + 1;
        continue;
      }
    }

    pushText(nodes, ch);
    index++;
  }

  return nodes;
}

function isUnsupportedBlock(
  lines: string[],
  index: number,
  lineNumber: number,
  filePath?: string
) {
  const line = lines[index];
  if (TILDE_FENCE.test(line)) {
    throw new ContentMarkdownError(
      'Unsupported code fence syntax; use backtick fences (```)',
      lineNumber,
      filePath
    );
  }
  if (HEADING_LINE.test(line)) {
    throw new ContentMarkdownError(
      'Headings are not supported inside lesson body text',
      lineNumber,
      filePath
    );
  }
  if (BLOCKQUOTE_LINE.test(line)) {
    throw new ContentMarkdownError(
      'Blockquotes are not supported in lesson Markdown',
      lineNumber,
      filePath
    );
  }
  if (HR_LINE.test(line)) {
    throw new ContentMarkdownError(
      'Horizontal rules are not supported in lesson Markdown',
      lineNumber,
      filePath
    );
  }
  if (MATH_LINE.test(line)) {
    throw new ContentMarkdownError(
      'Math blocks are not supported in lesson Markdown',
      lineNumber,
      filePath
    );
  }
  if (RAW_HTML_START.test(line)) {
    throw new ContentMarkdownError(
      'Raw HTML is not supported in lesson Markdown; wrap HTML examples in code',
      lineNumber,
      filePath
    );
  }
  if (TASK_LIST_LINE.test(line)) {
    throw new ContentMarkdownError(
      'Task lists are not supported in lesson Markdown',
      lineNumber,
      filePath
    );
  }
  if (NESTED_LIST_LINE.test(line)) {
    throw new ContentMarkdownError(
      'Nested lists are not supported in lesson Markdown',
      lineNumber,
      filePath
    );
  }
  if (
    UNORDERED_EMPTY_LIST_LINE.test(line) ||
    ORDERED_EMPTY_LIST_LINE.test(line)
  ) {
    throw new ContentMarkdownError(
      'List item must not be empty',
      lineNumber,
      filePath
    );
  }
  if (
    line.includes('|') &&
    index + 1 < lines.length &&
    TABLE_SEPARATOR.test(lines[index + 1])
  ) {
    throw new ContentMarkdownError(
      'Tables are not supported in lesson Markdown',
      lineNumber,
      filePath
    );
  }
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  return (
    /^[ \t]*$/.test(line) ||
    FENCE_OPEN.test(line) ||
    TILDE_FENCE.test(line) ||
    HEADING_LINE.test(line) ||
    BLOCKQUOTE_LINE.test(line) ||
    HR_LINE.test(line) ||
    MATH_LINE.test(line) ||
    RAW_HTML_START.test(line) ||
    TASK_LIST_LINE.test(line) ||
    NESTED_LIST_LINE.test(line) ||
    UNORDERED_LIST_LINE.test(line) ||
    UNORDERED_EMPTY_LIST_LINE.test(line) ||
    ORDERED_LIST_LINE.test(line) ||
    ORDERED_EMPTY_LIST_LINE.test(line) ||
    (line.includes('|') &&
      index + 1 < lines.length &&
      TABLE_SEPARATOR.test(lines[index + 1]))
  );
}

/**
 * Parses Ankiniki's constrained lesson Markdown subset into deterministic
 * block/inline nodes, rejecting raw HTML and unsupported syntax with line
 * diagnostics.
 */
export function parseContentMarkdown(
  input: string,
  options: ContentMarkdownParseOptions = {}
): ContentBlockNode[] {
  const startLine = options.startLine ?? 1;
  const filePath = options.filePath;
  const normalized = input.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: ContentBlockNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const lineNumber = startLine + index;

    if (/^[ \t]*$/.test(line)) {
      index++;
      continue;
    }

    const fenceMatch = FENCE_OPEN.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const language = fenceMatch[2] || undefined;
      const closePattern = new RegExp(`^\`{${fence.length},}[ \\t]*$`);
      const codeLines: string[] = [];
      index++;
      let closed = false;
      while (index < lines.length) {
        if (closePattern.test(lines[index])) {
          closed = true;
          index++;
          break;
        }
        codeLines.push(lines[index]);
        index++;
      }
      if (!closed) {
        throw new ContentMarkdownError(
          'Unclosed fenced code block',
          lineNumber,
          filePath
        );
      }
      blocks.push({
        type: 'codeBlock',
        ...(language ? { language } : {}),
        code: codeLines.join('\n'),
      });
      continue;
    }

    if (/^`{3,}/.test(line)) {
      throw new ContentMarkdownError(
        'Invalid code fence info string; use an optional language identifier only',
        lineNumber,
        filePath
      );
    }

    isUnsupportedBlock(lines, index, lineNumber, filePath);

    const unorderedMatch = UNORDERED_LIST_LINE.exec(line);
    const orderedMatch = ORDERED_LIST_LINE.exec(line);
    if (unorderedMatch || orderedMatch) {
      const ordered = Boolean(orderedMatch);
      const items: ContentInlineNode[][] = [];
      while (index < lines.length) {
        const current = lines[index];
        const currentLine = startLine + index;
        if (TASK_LIST_LINE.test(current)) {
          throw new ContentMarkdownError(
            'Task lists are not supported in lesson Markdown',
            currentLine,
            filePath
          );
        }
        if (NESTED_LIST_LINE.test(current)) {
          throw new ContentMarkdownError(
            'Nested lists are not supported in lesson Markdown',
            currentLine,
            filePath
          );
        }
        const match = ordered
          ? ORDERED_LIST_LINE.exec(current)
          : UNORDERED_LIST_LINE.exec(current);
        if (!match) {
          break;
        }
        items.push(parseInline(match[1], currentLine, filePath));
        index++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    const paragraphChildren: ContentInlineNode[] = [];
    let first = true;
    while (index < lines.length && (first || !isBlockStart(lines, index))) {
      const current = lines[index];
      const currentLine = startLine + index;
      if (!first) {
        paragraphChildren.push({ type: 'lineBreak' });
      }
      paragraphChildren.push(...parseInline(current, currentLine, filePath));
      first = false;
      index++;
    }
    blocks.push({ type: 'paragraph', children: paragraphChildren });
  }

  if (blocks.length === 0) {
    throw new ContentMarkdownError(
      'Markdown body must contain non-whitespace content',
      startLine,
      filePath
    );
  }

  return blocks;
}
