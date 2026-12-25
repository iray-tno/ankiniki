import { ContentMarkdownError, parseContentMarkdown } from './content-markdown';
import {
  CONTENT_SPEECH_LANGUAGE,
  isPortableContentPath,
  type ContentActivity,
  type ContentItemV2,
  type ContentRichText,
} from './content-package';

export class ContentAuthoringError extends Error {
  readonly line: number;
  readonly filePath?: string;

  constructor(message: string, line: number, filePath?: string) {
    super(
      filePath ? `${filePath}:${line}: ${message}` : `Line ${line}: ${message}`
    );
    this.name = 'ContentAuthoringError';
    this.line = line;
    this.filePath = filePath;
  }
}

export type ContentAudioMediaType =
  | 'audio/wav'
  | 'audio/mpeg'
  | 'audio/mp4'
  | 'audio/ogg';

export interface ContentAssetDraft {
  assetId: string;
  kind: 'audio';
  path: string;
  mediaType?: ContentAudioMediaType;
  visibility: 'public' | 'private';
  license?: string;
  line: number;
}

export interface ParsedLessonSource {
  packageId: string;
  revision: number;
  title: string;
  visibility: 'public' | 'private';
  license?: string;
  assets: ContentAssetDraft[];
  items: ContentItemV2[];
}

export interface ParseLessonMarkdownOptions {
  filePath?: string;
}

const IDENTITY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const AUDIO_MEDIA_TYPES = new Set<ContentAudioMediaType>([
  'audio/wav',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
]);

/** Long enough to start a sentence, too short to translate it word by word. */
const DEFAULT_SPEAK_SECONDS = 5;

interface LocatedScalar {
  value: string;
  line: number;
}

type LocatedObject = Record<string, LocatedScalar>;

interface LocatedBlock {
  scalars: Map<string, LocatedScalar>;
  lists: Map<string, Array<{ line: number; fields: LocatedObject }>>;
}

function unquoteScalar(raw: string, line: number, filePath?: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '';
  }
  if (trimmed.startsWith('"')) {
    if (trimmed.length < 2 || !trimmed.endsWith('"')) {
      throw new ContentAuthoringError(
        'Unclosed double-quoted string',
        line,
        filePath
      );
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== 'string') {
        throw new Error('not a string');
      }
      return parsed;
    } catch {
      throw new ContentAuthoringError(
        'Invalid double-quoted string escape',
        line,
        filePath
      );
    }
  }
  if (trimmed.startsWith("'")) {
    if (trimmed.length < 2 || !trimmed.endsWith("'")) {
      throw new ContentAuthoringError(
        'Unclosed single-quoted string',
        line,
        filePath
      );
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseKeyValue(
  text: string,
  line: number,
  filePath?: string
): { key: string; value: string } {
  const colon = text.indexOf(':');
  if (colon === -1) {
    throw new ContentAuthoringError(
      `Expected "key: value" declaration, got "${text.trim()}"`,
      line,
      filePath
    );
  }
  const key = text.slice(0, colon).trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) {
    throw new ContentAuthoringError(
      `Invalid declaration key "${key}"`,
      line,
      filePath
    );
  }
  return { key, value: text.slice(colon + 1) };
}

function parseMetadataBlock(
  lines: string[],
  startLine: number,
  allowedScalars: Set<string>,
  allowedLists: Set<string>,
  filePath?: string
): LocatedBlock {
  const scalars = new Map<string, LocatedScalar>();
  const lists = new Map<
    string,
    Array<{ line: number; fields: LocatedObject }>
  >();

  let index = 0;
  while (index < lines.length) {
    const rawLine = lines[index];
    const lineNumber = startLine + index;
    if (/^[ \t]*$/.test(rawLine) || /^[ \t]*#/.test(rawLine)) {
      index++;
      continue;
    }
    if (/^[ \t]/.test(rawLine)) {
      throw new ContentAuthoringError(
        'Unexpected indentation in metadata block',
        lineNumber,
        filePath
      );
    }
    const { key, value } = parseKeyValue(rawLine, lineNumber, filePath);
    if (allowedLists.has(key)) {
      if (lists.has(key)) {
        throw new ContentAuthoringError(
          `Duplicate metadata field "${key}"`,
          lineNumber,
          filePath
        );
      }
      const rest = value.trim();
      if (rest === '[]') {
        lists.set(key, []);
        index++;
        continue;
      }
      if (rest.length > 0) {
        throw new ContentAuthoringError(
          `Field "${key}" must be a YAML list`,
          lineNumber,
          filePath
        );
      }
      const entries: Array<{ line: number; fields: LocatedObject }> = [];
      index++;
      while (index < lines.length) {
        const entryLine = lines[index];
        const entryLineNumber = startLine + index;
        if (/^[ \t]*$/.test(entryLine) || /^[ \t]*#/.test(entryLine)) {
          index++;
          continue;
        }
        if (!/^[ \t]/.test(entryLine)) {
          break;
        }
        const itemStart = /^ {2}- (.*)$/.exec(entryLine);
        if (!itemStart) {
          throw new ContentAuthoringError(
            `Expected list entry "  - key: value" under "${key}"`,
            entryLineNumber,
            filePath
          );
        }
        const fields: LocatedObject = {};
        const first = parseKeyValue(itemStart[1], entryLineNumber, filePath);
        fields[first.key] = {
          value: unquoteScalar(first.value, entryLineNumber, filePath),
          line: entryLineNumber,
        };
        index++;
        while (index < lines.length) {
          const contLine = lines[index];
          const contLineNumber = startLine + index;
          if (/^[ \t]*$/.test(contLine) || /^[ \t]*#/.test(contLine)) {
            index++;
            continue;
          }
          if (/^ {2}- /.test(contLine) || !/^[ \t]/.test(contLine)) {
            break;
          }
          const contMatch = /^ {4}([^ ].*)$/.exec(contLine);
          if (!contMatch) {
            throw new ContentAuthoringError(
              `Expected 4-space indented field under "${key}" entry`,
              contLineNumber,
              filePath
            );
          }
          const field = parseKeyValue(contMatch[1], contLineNumber, filePath);
          if (field.key in fields) {
            throw new ContentAuthoringError(
              `Duplicate field "${field.key}" in "${key}" entry`,
              contLineNumber,
              filePath
            );
          }
          fields[field.key] = {
            value: unquoteScalar(field.value, contLineNumber, filePath),
            line: contLineNumber,
          };
          index++;
        }
        entries.push({ line: entryLineNumber, fields });
      }
      lists.set(key, entries);
      continue;
    }

    if (!allowedScalars.has(key)) {
      throw new ContentAuthoringError(
        `Unknown metadata field "${key}"`,
        lineNumber,
        filePath
      );
    }
    if (scalars.has(key)) {
      throw new ContentAuthoringError(
        `Duplicate metadata field "${key}"`,
        lineNumber,
        filePath
      );
    }
    scalars.set(key, {
      value: unquoteScalar(value, lineNumber, filePath),
      line: lineNumber,
    });
    index++;
  }

  return { scalars, lists };
}

function requireIdentity(
  field: LocatedScalar | undefined,
  name: string,
  fallbackLine: number,
  filePath?: string
): string {
  if (!field || !IDENTITY_PATTERN.test(field.value)) {
    throw new ContentAuthoringError(
      `Field "${name}" must be an explicit identifier matching ${IDENTITY_PATTERN.source}`,
      field?.line ?? fallbackLine,
      filePath
    );
  }
  return field.value;
}

function requireNonBlank(
  field: LocatedScalar | undefined,
  name: string,
  fallbackLine: number,
  filePath?: string
): string {
  if (!field || field.value.trim().length === 0) {
    throw new ContentAuthoringError(
      `Field "${name}" must contain a non-whitespace character`,
      field?.line ?? fallbackLine,
      filePath
    );
  }
  return field.value;
}

function parseVisibility(
  field: LocatedScalar | undefined,
  fallbackLine: number,
  filePath?: string
): 'public' | 'private' {
  if (!field || (field.value !== 'public' && field.value !== 'private')) {
    throw new ContentAuthoringError(
      'Field "visibility" must be "public" or "private"',
      field?.line ?? fallbackLine,
      filePath
    );
  }
  return field.value;
}

function parsePositiveInteger(
  field: LocatedScalar | undefined,
  name: string,
  fallbackLine: number,
  filePath?: string
): number {
  if (!field || !/^\d+$/.test(field.value)) {
    throw new ContentAuthoringError(
      `Field "${name}" must be a positive safe integer`,
      field?.line ?? fallbackLine,
      filePath
    );
  }
  const value = Number(field.value);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ContentAuthoringError(
      `Field "${name}" must be a positive safe integer`,
      field.line,
      filePath
    );
  }
  return value;
}

function parseNonNegativeNumber(
  field: LocatedScalar | undefined,
  name: string,
  fallbackLine: number,
  filePath?: string
): number {
  if (!field || !/^\d+(?:\.\d+)?$/.test(field.value)) {
    throw new ContentAuthoringError(
      `Field "${name}" must be a non-negative finite number`,
      field?.line ?? fallbackLine,
      filePath
    );
  }
  const value = Number(field.value);
  if (!Number.isFinite(value) || value < 0) {
    throw new ContentAuthoringError(
      `Field "${name}" must be a non-negative finite number`,
      field.line,
      filePath
    );
  }
  return value;
}

function parseHttpUrl(
  field: LocatedScalar,
  name: string,
  filePath?: string
): string {
  if (!/^https?:\/\/\S+$/i.test(field.value)) {
    throw new ContentAuthoringError(
      `Field "${name}" must be a valid http:// or https:// URL`,
      field.line,
      filePath
    );
  }
  try {
    const parsed = new URL(field.value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('bad protocol');
    }
    return field.value;
  } catch {
    throw new ContentAuthoringError(
      `Field "${name}" must be a valid http:// or https:// URL`,
      field.line,
      filePath
    );
  }
}

function parseSpeechLanguage(
  field: LocatedScalar | undefined,
  name: string,
  fallbackLine: number,
  filePath?: string
): string {
  if (!field || !CONTENT_SPEECH_LANGUAGE.test(field.value)) {
    throw new ContentAuthoringError(
      `Field "${name}" must be a language with its region, such as en-US`,
      field?.line ?? fallbackLine,
      filePath
    );
  }
  return field.value;
}

/**
 * The practice of items that declare none: `speak: en-US` in the frontmatter
 * makes a lesson of sentences to say, without repeating it for each of them.
 */
function parseDefaultActivities(
  frontmatter: LocatedBlock,
  filePath?: string
): ContentActivity[] | undefined {
  const speak = frontmatter.scalars.get('speak');
  const seconds = frontmatter.scalars.get('responseSeconds');
  if (!speak) {
    if (seconds) {
      throw new ContentAuthoringError(
        'Field "responseSeconds" needs "speak" in the frontmatter',
        seconds.line,
        filePath
      );
    }
    return undefined;
  }
  return [
    {
      activityId: 'speak',
      kind: 'speak',
      lang: parseSpeechLanguage(speak, 'speak', speak.line, filePath),
      responseSeconds: seconds
        ? parseNonNegativeNumber(
            seconds,
            'responseSeconds',
            seconds.line,
            filePath
          )
        : DEFAULT_SPEAK_SECONDS,
    },
  ];
}

function parseAssetDrafts(
  entries: Array<{ line: number; fields: LocatedObject }>,
  filePath?: string
): ContentAssetDraft[] {
  const allowedKeys = new Set([
    'assetId',
    'kind',
    'path',
    'mediaType',
    'visibility',
    'license',
  ]);
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();

  return entries.map(entry => {
    for (const [key, field] of Object.entries(entry.fields)) {
      if (!allowedKeys.has(key)) {
        throw new ContentAuthoringError(
          `Unknown asset field "${key}"`,
          field.line,
          filePath
        );
      }
    }
    const assetId = requireIdentity(
      entry.fields.assetId,
      'assetId',
      entry.line,
      filePath
    );
    if (seenIds.has(assetId)) {
      throw new ContentAuthoringError(
        `Duplicate asset ID "${assetId}"`,
        entry.fields.assetId.line,
        filePath
      );
    }
    seenIds.add(assetId);

    if (entry.fields.kind && entry.fields.kind.value !== 'audio') {
      throw new ContentAuthoringError(
        `Unsupported asset kind "${entry.fields.kind.value}"`,
        entry.fields.kind.line,
        filePath
      );
    }

    const assetPath = requireNonBlank(
      entry.fields.path,
      'path',
      entry.line,
      filePath
    );
    if (!isPortableContentPath(assetPath)) {
      throw new ContentAuthoringError(
        `Expected a portable relative asset path: "${assetPath}"`,
        entry.fields.path.line,
        filePath
      );
    }
    const lowered = assetPath.toLowerCase();
    if (seenPaths.has(lowered)) {
      throw new ContentAuthoringError(
        `Asset paths must be unique, including case: "${assetPath}"`,
        entry.fields.path.line,
        filePath
      );
    }
    seenPaths.add(lowered);

    let mediaType: ContentAudioMediaType | undefined;
    if (entry.fields.mediaType) {
      if (
        !AUDIO_MEDIA_TYPES.has(
          entry.fields.mediaType.value as ContentAudioMediaType
        )
      ) {
        throw new ContentAuthoringError(
          `Unsupported audio mediaType "${entry.fields.mediaType.value}"`,
          entry.fields.mediaType.line,
          filePath
        );
      }
      mediaType = entry.fields.mediaType.value as ContentAudioMediaType;
    }

    const assetVisibility = parseVisibility(
      entry.fields.visibility,
      entry.line,
      filePath
    );
    const license = entry.fields.license
      ? requireNonBlank(entry.fields.license, 'license', entry.line, filePath)
      : undefined;
    if (assetVisibility === 'public' && !license) {
      throw new ContentAuthoringError(
        `Public asset "${assetId}" requires an explicit license declaration`,
        entry.line,
        filePath
      );
    }

    return {
      assetId,
      kind: 'audio' as const,
      path: assetPath,
      ...(mediaType ? { mediaType } : {}),
      visibility: assetVisibility,
      ...(license ? { license } : {}),
      line: entry.line,
    };
  });
}

function parseActivities(
  entries: Array<{ line: number; fields: LocatedObject }>,
  assetIds: Set<string>,
  fallbackLine: number,
  filePath?: string
): ContentActivity[] {
  if (entries.length === 0) {
    throw new ContentAuthoringError(
      'Item must declare at least one activity',
      fallbackLine,
      filePath
    );
  }
  const seen = new Set<string>();
  return entries.map(entry => {
    const activityId = requireIdentity(
      entry.fields.activityId,
      'activityId',
      entry.line,
      filePath
    );
    if (seen.has(activityId)) {
      throw new ContentAuthoringError(
        `Duplicate activity ID "${activityId}" within item`,
        entry.fields.activityId.line,
        filePath
      );
    }
    seen.add(activityId);

    const kindField = entry.fields.kind;
    const kind = kindField?.value;
    if (kind === 'recall') {
      const allowed = new Set(['activityId', 'kind']);
      for (const [key, field] of Object.entries(entry.fields)) {
        if (!allowed.has(key)) {
          throw new ContentAuthoringError(
            `Unknown field "${key}" for recall activity`,
            field.line,
            filePath
          );
        }
      }
      return { activityId, kind: 'recall' };
    }

    if (kind === 'audio-response') {
      const allowed = new Set([
        'activityId',
        'kind',
        'promptAudioId',
        'answerAudioId',
        'responseSeconds',
      ]);
      for (const [key, field] of Object.entries(entry.fields)) {
        if (!allowed.has(key)) {
          throw new ContentAuthoringError(
            `Unknown field "${key}" for audio-response activity`,
            field.line,
            filePath
          );
        }
      }
      const promptAudioId = requireIdentity(
        entry.fields.promptAudioId,
        'promptAudioId',
        entry.line,
        filePath
      );
      if (!assetIds.has(promptAudioId)) {
        throw new ContentAuthoringError(
          `Unknown audio asset: ${promptAudioId}`,
          entry.fields.promptAudioId.line,
          filePath
        );
      }
      let answerAudioId: string | undefined;
      if (entry.fields.answerAudioId) {
        answerAudioId = requireIdentity(
          entry.fields.answerAudioId,
          'answerAudioId',
          entry.line,
          filePath
        );
        if (!assetIds.has(answerAudioId)) {
          throw new ContentAuthoringError(
            `Unknown audio asset: ${answerAudioId}`,
            entry.fields.answerAudioId.line,
            filePath
          );
        }
      }
      const responseSeconds = parseNonNegativeNumber(
        entry.fields.responseSeconds,
        'responseSeconds',
        entry.line,
        filePath
      );
      return {
        activityId,
        kind: 'audio-response',
        promptAudioId,
        ...(answerAudioId ? { answerAudioId } : {}),
        responseSeconds,
      };
    }

    if (kind === 'speak') {
      const allowed = new Set([
        'activityId',
        'kind',
        'lang',
        'responseSeconds',
      ]);
      for (const [key, field] of Object.entries(entry.fields)) {
        if (!allowed.has(key)) {
          throw new ContentAuthoringError(
            `Unknown field "${key}" for speak activity`,
            field.line,
            filePath
          );
        }
      }
      return {
        activityId,
        kind: 'speak',
        lang: parseSpeechLanguage(
          entry.fields.lang,
          'lang',
          entry.line,
          filePath
        ),
        responseSeconds: parseNonNegativeNumber(
          entry.fields.responseSeconds,
          'responseSeconds',
          entry.line,
          filePath
        ),
      };
    }

    throw new ContentAuthoringError(
      `Unsupported activity kind "${kind ?? ''}"`,
      kindField?.line ?? entry.line,
      filePath
    );
  });
}

function extractSectionBody(
  rawLines: string[],
  sectionStartLine: number
): { text: string; contentStartLine: number } | null {
  let start = 0;
  let end = rawLines.length;
  while (start < end && /^[ \t]*$/.test(rawLines[start])) {
    start++;
  }
  while (end > start && /^[ \t]*$/.test(rawLines[end - 1])) {
    end--;
  }
  if (start >= end) {
    return null;
  }
  return {
    text: rawLines.slice(start, end).join('\n'),
    contentStartLine: sectionStartLine + start,
  };
}

function buildSectionField(
  sectionName: string,
  rawLines: string[],
  sectionStartLine: number,
  headingLine: number,
  bodyFormat: 'markdown' | 'plain',
  filePath?: string
): ContentRichText {
  const extracted = extractSectionBody(rawLines, sectionStartLine);
  if (!extracted) {
    throw new ContentAuthoringError(
      `Section "${sectionName}" must not be empty`,
      headingLine,
      filePath
    );
  }
  if (bodyFormat === 'plain') {
    return { format: 'plain', text: extracted.text };
  }
  try {
    parseContentMarkdown(extracted.text, {
      startLine: extracted.contentStartLine,
      filePath,
    });
  } catch (error) {
    if (error instanceof ContentMarkdownError) {
      throw new ContentAuthoringError(
        error.message.replace(/^.+?:\d+: |^Line \d+: /, ''),
        error.line,
        filePath
      );
    }
    throw error;
  }
  return { format: 'markdown', text: extracted.text };
}

function parseItemBlock(
  itemId: string,
  itemHeadingLine: number,
  bodyLines: string[],
  bodyStartLine: number,
  assetIds: Set<string>,
  defaultActivities: ContentActivity[] | undefined,
  filePath?: string
): ContentItemV2 {
  let index = 0;
  while (index < bodyLines.length && /^[ \t]*$/.test(bodyLines[index])) {
    index++;
  }

  const metaLineNumber = bodyStartLine + index;
  const hasMeta =
    index < bodyLines.length && /^```meta[ \t]*$/.test(bodyLines[index]);
  if (!hasMeta && !defaultActivities) {
    throw new ContentAuthoringError(
      `Item "${itemId}" must start with a \`\`\`meta block declaring activities`,
      metaLineNumber,
      filePath
    );
  }
  if (hasMeta) {
    index++;
  }
  const metaStartLine = bodyStartLine + index;
  const metaLines: string[] = [];
  let metaClosed = !hasMeta;
  while (!metaClosed && index < bodyLines.length) {
    if (/^```[ \t]*$/.test(bodyLines[index])) {
      metaClosed = true;
      index++;
      break;
    }
    metaLines.push(bodyLines[index]);
    index++;
  }
  if (!metaClosed) {
    throw new ContentAuthoringError(
      `Unclosed \`\`\`meta block in item "${itemId}"`,
      metaLineNumber,
      filePath
    );
  }

  const meta = parseMetadataBlock(
    metaLines,
    metaStartLine,
    new Set(['bodyFormat', 'sourceUrl']),
    new Set(['activities']),
    filePath
  );

  let bodyFormat: 'markdown' | 'plain' = 'markdown';
  const formatField = meta.scalars.get('bodyFormat');
  if (formatField) {
    if (formatField.value !== 'markdown' && formatField.value !== 'plain') {
      throw new ContentAuthoringError(
        'Field "bodyFormat" must be "markdown" or "plain"',
        formatField.line,
        filePath
      );
    }
    bodyFormat = formatField.value;
  }

  const sourceUrlField = meta.scalars.get('sourceUrl');
  const sourceUrl = sourceUrlField
    ? parseHttpUrl(sourceUrlField, 'sourceUrl', filePath)
    : undefined;

  const declared = meta.lists.get('activities');
  const activities =
    !declared && defaultActivities
      ? defaultActivities
      : parseActivities(declared ?? [], assetIds, metaLineNumber, filePath);

  const sections = new Map<
    'Prompt' | 'Answer' | 'Explanation',
    { headingLine: number; startLine: number; lines: string[] }
  >();
  let currentSection: {
    name: 'Prompt' | 'Answer' | 'Explanation';
    headingLine: number;
    startLine: number;
    lines: string[];
  } | null = null;
  let openFenceLength: number | null = null;

  while (index < bodyLines.length) {
    const line = bodyLines[index];
    const lineNumber = bodyStartLine + index;

    if (openFenceLength !== null) {
      if (new RegExp(`^\`{${openFenceLength},}[ \\t]*$`).test(line)) {
        openFenceLength = null;
      }
      currentSection?.lines.push(line);
      index++;
      continue;
    }

    const fenceOpen = /^(`{3,})/.exec(line);
    if (fenceOpen && currentSection) {
      openFenceLength = fenceOpen[1].length;
      currentSection.lines.push(line);
      index++;
      continue;
    }

    const sectionHeading = /^###[ \t]+(.+?)[ \t]*$/.exec(line);
    if (sectionHeading) {
      const name = sectionHeading[1];
      if (name !== 'Prompt' && name !== 'Answer' && name !== 'Explanation') {
        throw new ContentAuthoringError(
          `Unknown section heading "### ${name}"; expected Prompt, Answer, or Explanation`,
          lineNumber,
          filePath
        );
      }
      if (sections.has(name)) {
        throw new ContentAuthoringError(
          `Duplicate section "### ${name}" in item "${itemId}"`,
          lineNumber,
          filePath
        );
      }
      currentSection = {
        name,
        headingLine: lineNumber,
        startLine: lineNumber + 1,
        lines: [],
      };
      sections.set(name, currentSection);
      index++;
      continue;
    }

    if (!currentSection) {
      if (/^[ \t]*$/.test(line)) {
        index++;
        continue;
      }
      throw new ContentAuthoringError(
        `Unexpected content before "### Prompt" in item "${itemId}"`,
        lineNumber,
        filePath
      );
    }

    currentSection.lines.push(line);
    index++;
  }

  const promptSection = sections.get('Prompt');
  if (!promptSection) {
    throw new ContentAuthoringError(
      `Item "${itemId}" is missing required section "### Prompt"`,
      itemHeadingLine,
      filePath
    );
  }
  const answerSection = sections.get('Answer');
  if (!answerSection) {
    throw new ContentAuthoringError(
      `Item "${itemId}" is missing required section "### Answer"`,
      itemHeadingLine,
      filePath
    );
  }
  const explanationSection = sections.get('Explanation');

  const prompt = buildSectionField(
    'Prompt',
    promptSection.lines,
    promptSection.startLine,
    promptSection.headingLine,
    bodyFormat,
    filePath
  );
  const answer = buildSectionField(
    'Answer',
    answerSection.lines,
    answerSection.startLine,
    answerSection.headingLine,
    bodyFormat,
    filePath
  );
  const explanation = explanationSection
    ? buildSectionField(
        'Explanation',
        explanationSection.lines,
        explanationSection.startLine,
        explanationSection.headingLine,
        bodyFormat,
        filePath
      )
    : undefined;

  return {
    itemId,
    prompt,
    answer,
    ...(explanation ? { explanation } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    activities,
  };
}

/**
 * Parses a Markdown lesson authoring document with explicit IDs and returns
 * a validated draft whose local audio assets can be resolved offline.
 */
export function parseLessonMarkdown(
  source: string,
  options: ParseLessonMarkdownOptions = {}
): ParsedLessonSource {
  const filePath = options.filePath;
  const lines = source.replace(/\r\n/g, '\n').split('\n');

  if (lines.length === 0 || !/^---[ \t]*$/.test(lines[0])) {
    throw new ContentAuthoringError(
      'Lesson Markdown must start with a "---" frontmatter block',
      1,
      filePath
    );
  }

  let frontmatterEnd = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^---[ \t]*$/.test(lines[i])) {
      frontmatterEnd = i;
      break;
    }
  }
  if (frontmatterEnd === -1) {
    throw new ContentAuthoringError(
      'Unclosed "---" frontmatter block',
      1,
      filePath
    );
  }

  const frontmatter = parseMetadataBlock(
    lines.slice(1, frontmatterEnd),
    2,
    new Set([
      'packageId',
      'revision',
      'title',
      'visibility',
      'license',
      'speak',
      'responseSeconds',
    ]),
    new Set(['assets']),
    filePath
  );

  const packageId = requireIdentity(
    frontmatter.scalars.get('packageId'),
    'packageId',
    1,
    filePath
  );
  const revision = parsePositiveInteger(
    frontmatter.scalars.get('revision'),
    'revision',
    1,
    filePath
  );
  const title = requireNonBlank(
    frontmatter.scalars.get('title'),
    'title',
    1,
    filePath
  );
  const pkgVisibility = parseVisibility(
    frontmatter.scalars.get('visibility'),
    1,
    filePath
  );
  const licenseField = frontmatter.scalars.get('license');
  const license = licenseField
    ? requireNonBlank(licenseField, 'license', 1, filePath)
    : undefined;
  if (pkgVisibility === 'public' && !license) {
    throw new ContentAuthoringError(
      'Public lesson requires an explicit license declaration',
      1,
      filePath
    );
  }

  const defaultActivities = parseDefaultActivities(frontmatter, filePath);
  const assets = parseAssetDrafts(
    frontmatter.lists.get('assets') ?? [],
    filePath
  );
  const assetIds = new Set(assets.map(asset => asset.assetId));

  const itemSlices: Array<{
    itemId: string;
    headingLine: number;
    startLine: number;
    lines: string[];
  }> = [];
  let currentItem: {
    itemId: string;
    headingLine: number;
    startLine: number;
    lines: string[];
  } | null = null;
  let openFenceLength: number | null = null;

  for (let i = frontmatterEnd + 1; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;

    if (openFenceLength !== null) {
      if (new RegExp(`^\`{${openFenceLength},}[ \\t]*$`).test(line)) {
        openFenceLength = null;
      }
      currentItem?.lines.push(line);
      continue;
    }

    const fenceOpen = /^(`{3,})/.exec(line);
    if (fenceOpen && currentItem) {
      openFenceLength = fenceOpen[1].length;
      currentItem.lines.push(line);
      continue;
    }

    if (/^##(?:[ \t]|$)/.test(line)) {
      const itemHeading = /^##[ \t]+item:[ \t]*(\S+)[ \t]*$/.exec(line);
      if (!itemHeading) {
        throw new ContentAuthoringError(
          'Item headings must declare an explicit ID as "## item: <itemId>"',
          lineNumber,
          filePath
        );
      }
      const itemId = itemHeading[1];
      if (!IDENTITY_PATTERN.test(itemId)) {
        throw new ContentAuthoringError(
          `Invalid item ID "${itemId}"`,
          lineNumber,
          filePath
        );
      }
      currentItem = {
        itemId,
        headingLine: lineNumber,
        startLine: lineNumber + 1,
        lines: [],
      };
      itemSlices.push(currentItem);
      continue;
    }

    if (!currentItem) {
      if (/^[ \t]*$/.test(line)) {
        continue;
      }
      throw new ContentAuthoringError(
        'Expected "## item: <itemId>" after frontmatter',
        lineNumber,
        filePath
      );
    }

    currentItem.lines.push(line);
  }

  if (itemSlices.length === 0) {
    throw new ContentAuthoringError(
      'Lesson must define at least one "## item: <itemId>"',
      frontmatterEnd + 1,
      filePath
    );
  }

  const seenItemIds = new Set<string>();
  const items = itemSlices.map(slice => {
    if (seenItemIds.has(slice.itemId)) {
      throw new ContentAuthoringError(
        `Duplicate item ID "${slice.itemId}"`,
        slice.headingLine,
        filePath
      );
    }
    seenItemIds.add(slice.itemId);
    return parseItemBlock(
      slice.itemId,
      slice.headingLine,
      slice.lines,
      slice.startLine,
      assetIds,
      defaultActivities,
      filePath
    );
  });

  return {
    packageId,
    revision,
    title,
    visibility: pkgVisibility,
    ...(license ? { license } : {}),
    assets,
    items,
  };
}
