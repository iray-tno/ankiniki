import type { AnkiConnectClient } from './anki-client';
import {
  CSS_URL,
  isLocalReference,
  MEDIA_ATTRIBUTE,
  SOUND_TAG,
} from './anki-exchange-archive';

export type MediaCheckTarget = Pick<
  AnkiConnectClient,
  | 'mediaFileNames'
  | 'findNotes'
  | 'notesInfo'
  | 'modelNames'
  | 'findModelsByName'
>;

export interface MediaCheck {
  /** Files in the media folder. */
  total: number;
  /** Files that nothing in the collection mentions. */
  unused: string[];
  /** Files that notes or note types play or show, but that do not exist. */
  missing: string[];
  /** Note types that put file names together, which nobody can look up. */
  composing: string[];
}

export interface MediaCheckOptions {
  /** Every file, instead of only those that a lesson brought. */
  all?: boolean;
}

/** How lesson audio is named: by its content. See `contentMediaName`. */
const LESSON_FILE = /^ankiniki-/;
/** Anki makes these from LaTeX, and names them by a hash of the source. */
const LATEX_FILE = /^latex-[0-9a-f]+\.(?:png|svg)$/i;
/** AnkiConnect drops these from a name, and would then delete another file. */
// eslint-disable-next-line no-control-regex
const CHANGED_ON_DELETE = /[\][><:"/?*^\\|\0\r\n]/;
/** Anything that looks like a file name, wherever it stands. */
const FILE_LIKE = /[^\s"'<>[\]:=(),;&/\\]+\.[A-Za-z0-9]{1,5}/g;
/** Found even between characters that could be part of another name. */
const LESSON_FILE_LIKE = /ankiniki-[\w-]+\.[A-Za-z0-9]{1,5}/g;
const NOTES_PER_REQUEST = 500;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

const decodeEntities = (text: string) =>
  text.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp));/gi,
    (whole, hex?: string, decimal?: string, name?: string) => {
      if (name) {
        return ENTITIES[name.toLowerCase()];
      }
      const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
  );

const decodeUri = (text: string) =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, encoded => {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  });

/** Some systems ignore case, and some change how accents are stored. */
const key = (name: string) => name.normalize('NFC').toLowerCase();

function* matches(text: string, patterns: RegExp[]) {
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const name = match.slice(1).find(group => group !== undefined);
      if (name !== undefined) {
        yield name.trim();
      }
    }
  }
}

/** What a collection says about its files, gathered text by text. */
class References {
  private readonly mentioned = new Set<string>();
  private readonly played = new Map<string, string>();

  add(text: string, patterns = [SOUND_TAG, MEDIA_ATTRIBUTE]) {
    const plain = decodeEntities(text);
    // Too many names only keep a file. A name that is missed would delete one.
    for (const variant of new Set([text, plain, decodeUri(plain)])) {
      for (const name of matches(variant, [
        SOUND_TAG,
        MEDIA_ATTRIBUTE,
        CSS_URL,
      ])) {
        this.mentioned.add(key(name));
      }
      for (const pattern of [FILE_LIKE, LESSON_FILE_LIKE]) {
        for (const [name] of variant.matchAll(pattern)) {
          this.mentioned.add(key(name));
        }
      }
      // A template may play a field that holds nothing but the name.
      this.mentioned.add(key(variant.replace(/<[^>]*>/g, '').trim()));
    }
    for (const name of matches(plain, patterns)) {
      if (isLocalReference(name) && !name.includes('{{')) {
        this.played.set(key(name), name);
      }
    }
  }

  mentions(file: string) {
    return this.mentioned.has(key(file));
  }

  missingFrom(files: string[]): string[] {
    const existing = new Set(files.map(key));
    const missing = [...this.played.values()]
      .filter(
        name => !existing.has(key(name)) && !existing.has(key(decodeUri(name)))
      )
      .map(decodeUri);
    return [...new Set(missing)].sort();
  }
}

/** `{{Word}}.mp3` and the like: the whole name stands nowhere. */
const composesNames = (text: string) =>
  [...matches(text, [SOUND_TAG, MEDIA_ATTRIBUTE, CSS_URL])].some(
    name => name.includes('{{') && !/^\{\{[^{}]*\}\}$/.test(name)
  );

/**
 * Compares the media folder with every note and note type of the collection. It
 * is more careful than Anki's own check, which also calls files unused that only
 * a template or a style sheet shows.
 */
export async function checkMedia(
  target: MediaCheckTarget,
  { all = false }: MediaCheckOptions = {}
): Promise<MediaCheck> {
  // Files first: one that is added from now on is not in the list.
  const files = await target.mediaFileNames();
  const references = new References();

  const models = await target.findModelsByName(await target.modelNames());
  const composing: string[] = [];
  for (const model of models) {
    const templates = model.tmpls.flatMap(({ qfmt, afmt }) => [qfmt, afmt]);
    [model.css, ...templates].forEach(text =>
      references.add(text, [SOUND_TAG, MEDIA_ATTRIBUTE, CSS_URL])
    );
    if (templates.some(composesNames)) {
      composing.push(model.name);
    }
  }

  const ids = await target.findNotes('');
  if (ids.length === 0 && files.length > 0) {
    throw new Error(
      'Anki returned no notes, so every file would look unused. Is the right profile open?'
    );
  }
  for (let i = 0; i < ids.length; i += NOTES_PER_REQUEST) {
    const batch = ids.slice(i, i + NOTES_PER_REQUEST);
    const notes = await target.notesInfo(batch);
    if (notes.length !== batch.length || notes.some(note => !note?.fields)) {
      // Going on would call the files of the notes that are not here unused.
      throw new Error('Anki did not return every note. Try again');
    }
    for (const { fields } of notes) {
      Object.values(fields).forEach(({ value }) => references.add(value));
    }
  }

  return {
    total: files.length,
    unused: files
      .filter(
        file =>
          (all || LESSON_FILE.test(file)) &&
          !file.startsWith('_') &&
          !LATEX_FILE.test(file) &&
          !CHANGED_ON_DELETE.test(file) &&
          file === file.normalize('NFC') &&
          !references.mentions(file)
      )
      .sort(),
    missing: references.missingFrom(files),
    composing: composing.sort(),
  };
}

export interface MediaCleanResult {
  deleted: string[];
  /** Used again by now, or not deleted by Anki. */
  kept: string[];
}

/** Moves files to Anki's media trash, if they are still unused. */
export async function deleteUnusedMedia(
  files: string[],
  target: MediaCheckTarget & Pick<AnkiConnectClient, 'deleteMediaFile'>,
  options: MediaCheckOptions = {}
): Promise<MediaCleanResult> {
  const unused = new Set((await checkMedia(target, options)).unused);
  for (const file of files) {
    if (unused.has(file)) {
      await target.deleteMediaFile(file);
    }
  }
  const left = new Set(await target.mediaFileNames());
  return {
    deleted: files.filter(file => !left.has(file)),
    kept: files.filter(file => left.has(file)),
  };
}
