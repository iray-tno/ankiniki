import type {
  ExchangeUpdatePlan,
  ExchangeUpdateResult,
} from '@ankiniki/shared';

/** What to do with notes that already exist in Anki. */
export interface ImportMode {
  /** Update them. Otherwise they block the import as duplicates. */
  update: boolean;
  /** Also overwrite notes edited in Anki after the archive was created. */
  overwriteNewer: boolean;
}

/** What importing an exchange archive would do, planned by the Rust core. */
export interface ArchivePreview {
  /** Passed back to import exactly what was shown. */
  id: number;
  fileName: string;
  createdAt: string;
  generator: string;
  sourceDecks: string[];
  mode: ImportMode;
  /** Without update mode, only its `create` part is used. */
  plan: ExchangeUpdatePlan;
}

export interface ArchiveExport {
  fileName: string;
  notes: number;
  cards: number;
  models: number;
  media: number;
}

export type ArchiveImport =
  | { status: 'applied'; result: ExchangeUpdateResult }
  /** Something changed since the preview; nothing was written. */
  | { status: 'changed'; preview: ArchivePreview };

export type Theme = 'light' | 'dark' | 'system';

export interface AppSettings {
  ankiConnectUrl: string;
  theme: Theme;
  /** Cards loaded per study session (1-100). */
  studySessionSize: number;
}

/** The files behind a card's audio marks, by number; null is speech. */
export interface CardSounds {
  question: (string | null)[];
  answer: (string | null)[];
  /** Whether the options of the card's deck play audio when a side is shown. */
  autoplay: boolean;
}

/** Raw AnkiConnect `cardsInfo` entry (only the fields the desktop reads). */
export interface AnkiCardInfo {
  cardId: number;
  /** The template's position in the note type, from 0. */
  ord: number;
  /** HTML rendered by Anki, starting with the note type's CSS. */
  question: string;
  answer: string;
  fields: Record<string, { value: string; order: number }>;
  /** 0 is a new card. */
  type?: number;
  /** 1 is a card in learning, whose `due` is a time in seconds since 1970. */
  queue: number;
  due: number;
}

export interface AnkiNote {
  noteId: number;
  modelName: string;
  /** Raw HTML, in the order of the note type. */
  fields: { name: string; value: string }[];
  tags: string[];
  cards: number;
}

/** Only the changed parts, each with the state it was based on. */
export interface NoteEdit {
  fields: { name: string; before: string; after: string }[];
  tags?: { before: string[]; after: string[] };
}

export interface StudyCards {
  cards: AnkiCardInfo[];
  /** Available today, before applying the session size. */
  due: number;
  new: number;
  /** By card ID; missing for cards whose audio could not be looked up. */
  sounds: Record<number, CardSounds>;
}
