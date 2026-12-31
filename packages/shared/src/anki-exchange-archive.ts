import { z } from 'zod';
import { AnkiRawFieldsSchema } from './anki-exchange';
import { AnkinikiError } from './types';

/**
 * Versioned exchange archive: note content plus model definitions, the deck of
 * each card and referenced media. It is not a collection backup: scheduling,
 * review history, note GUIDs and deck options are not included.
 * See docs/reference/exchange-archive.md.
 */
export const EXCHANGE_ARCHIVE_FORMAT = 'ankiniki-exchange';
export const EXCHANGE_ARCHIVE_FORMAT_VERSION = 1;

export const EXCHANGE_ARCHIVE_FILES = {
  manifest: 'manifest.json',
  models: 'models.json',
  notes: 'notes.json',
  cards: 'cards.json',
  media: 'media.json',
} as const;

/** Hashes bytes to lowercase hex SHA-256. Injected so this module stays portable. */
export type Sha256 = (bytes: Uint8Array) => string;

export class ExchangeArchiveError extends AnkinikiError {
  constructor(
    message: string,
    public readonly issues: string[] = []
  ) {
    super(
      issues.length > 0 ? `${message}\n- ${issues.join('\n- ')}` : message,
      'EXCHANGE_ARCHIVE_ERROR',
      400
    );
    this.name = 'ExchangeArchiveError';
  }
}

const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/, 'Expected SHA-256 hex');
const ankiId = z.number().int().safe().positive();
const nonEmpty = z.string().min(1);
const utcTimestamp = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/,
    'Expected a UTC timestamp'
  );

/** Anki's media folder is flat: a name is a single path segment. */
export function isExchangeMediaName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !/[/\\\0]/.test(name) &&
    name.trim() === name
  );
}

function unique<T>(values: T[]): boolean {
  return new Set(values).size === values.length;
}

export const ExchangeModelSchema = z
  .object({
    name: nonEmpty,
    kind: z.enum(['standard', 'cloze']),
    fields: z
      .array(nonEmpty)
      .min(1)
      .refine(unique, 'Field names must be unique'),
    templates: z
      .array(
        z
          .object({ name: nonEmpty, front: z.string(), back: z.string() })
          .strict()
      )
      .min(1)
      .refine(
        templates => unique(templates.map(t => t.name)),
        'Template names must be unique'
      ),
    css: z.string(),
  })
  .strict();

export const ExchangeNoteSchema = z
  .object({
    noteId: ankiId,
    modelName: nonEmpty,
    tags: z.array(nonEmpty),
    fields: AnkiRawFieldsSchema,
  })
  .strict();

export const ExchangeCardSchema = z
  .object({
    cardId: ankiId,
    noteId: ankiId,
    /** Template index for standard models; cloze number minus one for cloze. */
    ord: z.number().int().nonnegative(),
    deckName: nonEmpty,
  })
  .strict();

export const ExchangeMediaSchema = z
  .object({
    name: z
      .string()
      .refine(isExchangeMediaName, 'Media names must be one path segment'),
    sha256: sha256Hex,
    byteLength: z.number().int().safe().nonnegative(),
    path: z.string(),
  })
  .strict()
  .refine(media => media.path === `media/${media.sha256}`, {
    message: 'Media path must be media/<sha256>',
    path: ['path'],
  });

const ArchiveFileSchema = z
  .object({
    path: nonEmpty,
    sha256: sha256Hex,
    byteLength: z.number().int().safe().nonnegative(),
  })
  .strict();

export const ExchangeManifestSchema = z
  .object({
    format: z.literal(EXCHANGE_ARCHIVE_FORMAT),
    formatVersion: z.literal(EXCHANGE_ARCHIVE_FORMAT_VERSION),
    createdAt: utcTimestamp,
    generator: z.object({ name: nonEmpty, version: nonEmpty }).strict(),
    source: z.discriminatedUnion('kind', [
      z
        .object({
          kind: z.literal('ankiconnect'),
          ankiConnectVersion: z.number().int().positive(),
          decks: z.array(nonEmpty).min(1),
          query: nonEmpty.optional(),
        })
        .strict(),
      /** Cards of a lesson, which may never have been in Anki. */
      z
        .object({
          kind: z.literal('lesson'),
          packageId: nonEmpty,
          revision: z.number().int().safe().positive(),
          decks: z.array(nonEmpty).min(1),
        })
        .strict(),
    ]),
    /** Fixed for v1 so readers never have to guess what is included. */
    guarantees: z
      .object({
        noteContent: z.literal(true),
        modelDefinitions: z.literal(true),
        cardDecks: z.literal(true),
        media: z.literal(true),
        noteGuids: z.literal(false),
        scheduling: z.literal(false),
        consistentSnapshot: z.literal(false),
      })
      .strict(),
    counts: z
      .object({
        models: z.number().int().nonnegative(),
        notes: z.number().int().nonnegative(),
        cards: z.number().int().nonnegative(),
        media: z.number().int().nonnegative(),
      })
      .strict(),
    files: z.array(ArchiveFileSchema).min(4),
  })
  .strict();

export type ExchangeModel = z.infer<typeof ExchangeModelSchema>;
export type ExchangeNote = z.infer<typeof ExchangeNoteSchema>;
export type ExchangeCard = z.infer<typeof ExchangeCardSchema>;
export type ExchangeMedia = z.infer<typeof ExchangeMediaSchema>;
export type ExchangeManifest = z.infer<typeof ExchangeManifestSchema>;

export const EXCHANGE_ARCHIVE_GUARANTEES: ExchangeManifest['guarantees'] = {
  noteContent: true,
  modelDefinitions: true,
  cardDecks: true,
  media: true,
  noteGuids: false,
  scheduling: false,
  consistentSnapshot: false,
};

/** Parsed, verified archive content. Media bytes are keyed by `media/<sha256>`. */
export interface ExchangeArchive {
  manifest: ExchangeManifest;
  models: ExchangeModel[];
  notes: ExchangeNote[];
  cards: ExchangeCard[];
  media: ExchangeMedia[];
  mediaBytes: Map<string, Uint8Array>;
}

/** Decodes AnkiConnect's base64 media payloads without Node's Buffer. */
export function decodeBase64Bytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Encodes bytes as base64 for AnkiConnect without Node's Buffer. */
export function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// ── Media references ────────────────────────────────────────────────────────

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
};

function decodeReference(raw: string): string {
  const unescaped = raw.replace(
    /&(amp|lt|gt|quot|apos|#39);/g,
    (_, name: string) => HTML_ENTITIES[name]
  );
  try {
    return decodeURIComponent(unescaped);
  } catch {
    return unescaped;
  }
}

export function isLocalReference(name: string): boolean {
  return !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(name) && name.length > 0;
}

export const SOUND_TAG = /\[sound:([^\]]+)\]/g;
export const MEDIA_ATTRIBUTE =
  /<(?:img|audio|video|source|track|embed|object)\b[^>]*?\s(?:src|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
export const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi;
const UNDERSCORE_FILE = /["'(\s]((?:_)[^"'()\s<>]+\.[A-Za-z0-9]+)(?=["')\s])/g;

function collect(text: string, pattern: RegExp, into: Set<string>): void {
  for (const match of text.matchAll(pattern)) {
    const raw = match.slice(1).find(group => group !== undefined);
    if (raw === undefined) {
      continue;
    }
    const name = decodeReference(raw.trim());
    if (isLocalReference(name)) {
      into.add(name);
    }
  }
}

/** Media file names referenced from a note field (`[sound:]` and media tags). */
export function extractFieldMediaReferences(value: string): string[] {
  const names = new Set<string>();
  collect(value, SOUND_TAG, names);
  collect(value, MEDIA_ATTRIBUTE, names);
  return [...names].sort();
}

/**
 * Media referenced from templates or CSS: media tags, CSS `url()` and quoted
 * `_`-prefixed file names, which Anki keeps as template assets.
 */
export function extractModelMediaReferences(model: ExchangeModel): string[] {
  const names = new Set<string>();
  const texts = [
    model.css,
    ...model.templates.flatMap(template => [template.front, template.back]),
  ];
  for (const text of texts) {
    collect(text, SOUND_TAG, names);
    collect(text, MEDIA_ATTRIBUTE, names);
    collect(text, CSS_URL, names);
    collect(` ${text} `, UNDERSCORE_FILE, names);
  }
  return [...names].sort();
}

/** Every media name the notes and their models reference, sorted. */
export function collectArchiveMediaReferences(
  models: ExchangeModel[],
  notes: ExchangeNote[]
): string[] {
  const usedModels = new Set(notes.map(note => note.modelName));
  const names = new Set<string>();
  for (const model of models) {
    if (usedModels.has(model.name)) {
      extractModelMediaReferences(model).forEach(name => names.add(name));
    }
  }
  for (const note of notes) {
    for (const value of Object.values(note.fields)) {
      extractFieldMediaReferences(value).forEach(name => names.add(name));
    }
  }
  return [...names].sort();
}

// ── Consistency ─────────────────────────────────────────────────────────────

function duplicates<T>(values: T[]): T[] {
  const seen = new Set<T>();
  const repeated = new Set<T>();
  for (const value of values) {
    (seen.has(value) ? repeated : seen).add(value);
  }
  return [...repeated];
}

/** Cross-file problems; an empty list means the content is consistent. */
export function findExchangeArchiveIssues(
  content: Pick<ExchangeArchive, 'models' | 'notes' | 'cards' | 'media'>
): string[] {
  const issues: string[] = [];
  const { models, notes, cards, media } = content;

  duplicates(models.map(m => m.name)).forEach(name =>
    issues.push(`Model "${name}" is defined more than once`)
  );
  duplicates(notes.map(n => n.noteId)).forEach(id =>
    issues.push(`Note ${id} appears more than once`)
  );
  duplicates(cards.map(c => c.cardId)).forEach(id =>
    issues.push(`Card ${id} appears more than once`)
  );
  duplicates(media.map(m => m.name)).forEach(name =>
    issues.push(`Media "${name}" appears more than once`)
  );

  const modelsByName = new Map(models.map(model => [model.name, model]));
  const notesById = new Map(notes.map(note => [note.noteId, note]));
  const cardNoteIds = new Set(cards.map(card => card.noteId));

  for (const note of notes) {
    const model = modelsByName.get(note.modelName);
    if (!model) {
      issues.push(
        `Note ${note.noteId} uses undefined model "${note.modelName}"`
      );
      continue;
    }
    const names = Object.keys(note.fields);
    const missing = model.fields.filter(field => !names.includes(field));
    const extra = names.filter(field => !model.fields.includes(field));
    if (missing.length > 0 || extra.length > 0) {
      const details = [
        missing.length ? `missing: ${missing.join(', ')}` : '',
        extra.length ? `extra: ${extra.join(', ')}` : '',
      ].filter(Boolean);
      issues.push(
        `Note ${note.noteId} fields do not match model "${model.name}"; ${details.join('; ')}`
      );
    }
    if (!cardNoteIds.has(note.noteId)) {
      issues.push(`Note ${note.noteId} has no cards`);
    }
  }

  for (const card of cards) {
    const note = notesById.get(card.noteId);
    if (!note) {
      issues.push(`Card ${card.cardId} refers to missing note ${card.noteId}`);
      continue;
    }
    const model = modelsByName.get(note.modelName);
    if (model?.kind === 'standard' && card.ord >= model.templates.length) {
      issues.push(
        `Card ${card.cardId} uses template ${card.ord}, but model "${model.name}" has ${model.templates.length}`
      );
    }
  }

  const usedModels = new Set(notes.map(note => note.modelName));
  models
    .filter(model => !usedModels.has(model.name))
    .forEach(model =>
      issues.push(`Model "${model.name}" is not used by any note`)
    );

  const referenced = new Set(collectArchiveMediaReferences(models, notes));
  const included = new Set(media.map(m => m.name));
  [...referenced]
    .filter(name => !included.has(name))
    .forEach(name => issues.push(`Referenced media "${name}" is not included`));
  [...included]
    .filter(name => !referenced.has(name))
    .forEach(name => issues.push(`Media "${name}" is not referenced`));

  return issues;
}

// ── Writing ─────────────────────────────────────────────────────────────────

export interface ExchangeArchiveInput {
  createdAt: string;
  generator: ExchangeManifest['generator'];
  source: ExchangeManifest['source'];
  models: ExchangeModel[];
  notes: ExchangeNote[];
  cards: ExchangeCard[];
  media: Array<{ name: string; bytes: Uint8Array }>;
}

const encoder = new TextEncoder();

function jsonBytes(value: unknown): Uint8Array {
  return encoder.encode(`${JSON.stringify(value, null, 2)}\n`);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Builds the archive's files (path → bytes) in a deterministic order.
 * Throws ExchangeArchiveError listing every problem instead of writing a
 * partial archive.
 */
export function buildExchangeArchiveFiles(
  input: ExchangeArchiveInput,
  sha256: Sha256
): Map<string, Uint8Array> {
  const parse = <T>(schema: z.ZodType<T>, value: unknown, label: string) => {
    const result = schema.safeParse(value);
    if (!result.success) {
      throw new ExchangeArchiveError(
        `Invalid ${label}`,
        result.error.issues.map(
          issue => `${issue.path.join('.') || label}: ${issue.message}`
        )
      );
    }
    return result.data;
  };

  const models = parse(z.array(ExchangeModelSchema), input.models, 'models')
    .slice()
    .sort((a, b) => compareText(a.name, b.name));
  const notes = parse(z.array(ExchangeNoteSchema), input.notes, 'notes')
    .slice()
    .sort((a, b) => a.noteId - b.noteId);
  const cards = parse(z.array(ExchangeCardSchema), input.cards, 'cards')
    .slice()
    .sort((a, b) => a.cardId - b.cardId);

  const mediaBytes = new Map<string, Uint8Array>();
  const media: ExchangeMedia[] = input.media
    .map(({ name, bytes }) => {
      const hash = sha256(bytes);
      const path = `media/${hash}`;
      mediaBytes.set(path, bytes);
      return parse(
        ExchangeMediaSchema,
        { name, sha256: hash, byteLength: bytes.byteLength, path },
        `media "${name}"`
      );
    })
    .sort((a, b) => compareText(a.name, b.name));

  const issues = findExchangeArchiveIssues({ models, notes, cards, media });
  if (issues.length > 0) {
    throw new ExchangeArchiveError('Archive content is inconsistent', issues);
  }

  const files = new Map<string, Uint8Array>([
    [EXCHANGE_ARCHIVE_FILES.models, jsonBytes(models)],
    [EXCHANGE_ARCHIVE_FILES.notes, jsonBytes(notes)],
    [EXCHANGE_ARCHIVE_FILES.cards, jsonBytes(cards)],
    [EXCHANGE_ARCHIVE_FILES.media, jsonBytes(media)],
  ]);
  [...mediaBytes.keys()]
    .sort()
    .forEach(path => files.set(path, mediaBytes.get(path)!));

  const manifest = parse(
    ExchangeManifestSchema,
    {
      format: EXCHANGE_ARCHIVE_FORMAT,
      formatVersion: EXCHANGE_ARCHIVE_FORMAT_VERSION,
      createdAt: input.createdAt,
      generator: input.generator,
      source: input.source,
      guarantees: EXCHANGE_ARCHIVE_GUARANTEES,
      counts: {
        models: models.length,
        notes: notes.length,
        cards: cards.length,
        media: media.length,
      },
      files: [...files].map(([path, bytes]) => ({
        path,
        sha256: sha256(bytes),
        byteLength: bytes.byteLength,
      })),
    },
    'manifest'
  );

  return new Map([
    [EXCHANGE_ARCHIVE_FILES.manifest, jsonBytes(manifest)],
    ...files,
  ]);
}

// ── Reading ─────────────────────────────────────────────────────────────────

const decoder = new TextDecoder('utf-8', { fatal: true });

function readJson(files: Map<string, Uint8Array>, path: string): unknown {
  const bytes = files.get(path);
  if (!bytes) {
    throw new ExchangeArchiveError(`Archive is missing ${path}`);
  }
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw new ExchangeArchiveError(
      `${path} is not valid UTF-8 JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Parses and verifies archive files (path → bytes): format and version first,
 * then file hashes and sizes, schemas and cross-file consistency. Rejects
 * unknown versions, unknown keys and files not listed in the manifest.
 */
export function readExchangeArchiveFiles(
  files: Map<string, Uint8Array>,
  sha256: Sha256
): ExchangeArchive {
  const rawManifest = readJson(files, EXCHANGE_ARCHIVE_FILES.manifest);
  const header = z
    .object({ format: z.unknown(), formatVersion: z.unknown() })
    .safeParse(rawManifest);
  if (!header.success || header.data.format !== EXCHANGE_ARCHIVE_FORMAT) {
    throw new ExchangeArchiveError(
      `Not an ${EXCHANGE_ARCHIVE_FORMAT} archive (manifest format: ${JSON.stringify(header.success ? header.data.format : undefined)})`
    );
  }
  if (header.data.formatVersion !== EXCHANGE_ARCHIVE_FORMAT_VERSION) {
    throw new ExchangeArchiveError(
      `Unsupported ${EXCHANGE_ARCHIVE_FORMAT} version ${JSON.stringify(header.data.formatVersion)}; this version reads ${EXCHANGE_ARCHIVE_FORMAT_VERSION}`
    );
  }

  const issues: string[] = [];
  const schemaIssues = (label: string, error: z.ZodError) =>
    error.issues.forEach(issue =>
      issues.push(
        `${label}: ${issue.path.join('.') || '(root)'}: ${issue.message}`
      )
    );

  const manifestResult = ExchangeManifestSchema.safeParse(rawManifest);
  if (!manifestResult.success) {
    schemaIssues(EXCHANGE_ARCHIVE_FILES.manifest, manifestResult.error);
    throw new ExchangeArchiveError('Invalid archive manifest', issues);
  }
  const manifest = manifestResult.data;

  const listed = new Map(manifest.files.map(file => [file.path, file]));
  if (listed.size !== manifest.files.length) {
    issues.push('manifest.json lists a file more than once');
  }
  for (const required of [
    EXCHANGE_ARCHIVE_FILES.models,
    EXCHANGE_ARCHIVE_FILES.notes,
    EXCHANGE_ARCHIVE_FILES.cards,
    EXCHANGE_ARCHIVE_FILES.media,
  ]) {
    if (!listed.has(required)) {
      issues.push(`manifest.json does not list ${required}`);
    }
  }
  for (const [path, file] of listed) {
    const bytes = files.get(path);
    if (!bytes) {
      issues.push(`${path} is listed but missing`);
    } else if (bytes.byteLength !== file.byteLength) {
      issues.push(
        `${path} is ${bytes.byteLength} bytes, manifest says ${file.byteLength}`
      );
    } else if (sha256(bytes) !== file.sha256) {
      issues.push(`${path} does not match its SHA-256`);
    }
  }
  for (const path of files.keys()) {
    if (path !== EXCHANGE_ARCHIVE_FILES.manifest && !listed.has(path)) {
      issues.push(`${path} is not listed in manifest.json`);
    }
  }
  if (issues.length > 0) {
    throw new ExchangeArchiveError('Archive files failed verification', issues);
  }

  const section = <T>(schema: z.ZodType<T>, path: string): T[] => {
    const result = z.array(schema).safeParse(readJson(files, path));
    if (!result.success) {
      schemaIssues(path, result.error);
      return [];
    }
    return result.data;
  };
  const models = section(ExchangeModelSchema, EXCHANGE_ARCHIVE_FILES.models);
  const notes = section(ExchangeNoteSchema, EXCHANGE_ARCHIVE_FILES.notes);
  const cards = section(ExchangeCardSchema, EXCHANGE_ARCHIVE_FILES.cards);
  const media = section(ExchangeMediaSchema, EXCHANGE_ARCHIVE_FILES.media);
  if (issues.length > 0) {
    throw new ExchangeArchiveError('Archive content failed validation', issues);
  }

  const mediaBytes = new Map<string, Uint8Array>();
  for (const entry of media) {
    const file = listed.get(entry.path);
    if (!file) {
      issues.push(`Media "${entry.name}" file ${entry.path} is not listed`);
    } else if (file.byteLength !== entry.byteLength) {
      issues.push(`Media "${entry.name}" size does not match ${entry.path}`);
    } else {
      mediaBytes.set(entry.path, files.get(entry.path)!);
    }
  }
  const mediaPaths = new Set(media.map(entry => entry.path));
  for (const path of listed.keys()) {
    if (path.startsWith('media/') && !mediaPaths.has(path)) {
      issues.push(`${path} is not described in media.json`);
    }
  }

  const counts = {
    models: models.length,
    notes: notes.length,
    cards: cards.length,
    media: media.length,
  };
  for (const key of Object.keys(counts) as Array<keyof typeof counts>) {
    if (manifest.counts[key] !== counts[key]) {
      issues.push(
        `manifest counts ${manifest.counts[key]} ${key}, archive has ${counts[key]}`
      );
    }
  }

  issues.push(...findExchangeArchiveIssues({ models, notes, cards, media }));
  if (issues.length > 0) {
    throw new ExchangeArchiveError('Archive content is inconsistent', issues);
  }

  return { manifest, models, notes, cards, media, mediaBytes };
}
