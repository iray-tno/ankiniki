import type { CardSide } from './cardSounds';
import type {
  ExchangeUpdatePlan,
  ExchangeUpdateResult,
  RestorePlan,
  UndoPlan,
  UndoResult,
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

/** Cards left to study today. */
export interface StudyCounts {
  new: number;
  learning: number;
  review: number;
}

export interface LocalDeck extends StudyCounts {
  name: string;
  cards: number;
}

/** What adding an archive to the local collection changed, in notes. */
export interface LocalImport {
  fileName: string;
  added: number;
  updated: number;
  unchanged: number;
  /** Left alone, because a newer archive was added before. */
  older: number;
}

/** A card of the local collection, rendered as Anki would. */
export interface LocalCard extends CardContent {
  /** Sent back with the answer; an answer to an older one is refused. */
  version: number;
  state: 'new' | 'learning' | 'review' | 'relearning';
  sounds: Pick<CardSounds, CardSide>;
  /** When each rating, from "again" to "easy", shows the card again. */
  due: Array<{ minutes: number } | { days: number }>;
}

export interface LocalStudy {
  card: LocalCard | null;
  left: StudyCounts;
}

export interface ArchiveExport {
  fileName: string;
  notes: number;
  cards: number;
  models: number;
  media: number;
}

export interface DeckBackup {
  deck: string;
  path: string;
  /** Cards of the deck that a filtered deck had borrowed. */
  missingCards: number;
}

/** An update whose replaced text was saved on this computer. */
export interface RecordedUpdate {
  id: string;
  createdAt: string;
  /** Name of the archive. */
  source: string;
  notes: number;
  undoneAt: string | null;
}

export type UpdateUndo =
  | { status: 'applied'; result: UndoResult }
  /** Something changed since the plan was shown; nothing was written. */
  | { status: 'changed'; plan: UndoPlan };

export interface RestorePreview {
  id: number;
  fileName: string;
  /** Note IDs by what the import does; null when only Anki can tell. */
  plan: RestorePlan | null;
}

export type RestoreAnswer =
  /** `missing` lists notes that did not come back. */
  | { status: 'applied'; restored: number; missing: number[] }
  /** Anki changed since the preview; nothing was imported. */
  | { status: 'changed'; preview: RestorePreview };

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

/** Text-to-speech in a card. */
export interface CardSpeech {
  html: string;
  /** As in Anki, e.g. `en_US`. */
  lang: string;
  speed: number;
  /** Preferred voices, by Anki's names. */
  voices: string[];
}

/** A file in Anki's media folder, speech, or null when only Anki knows it. */
export type SoundSource = string | CardSpeech | null;

/** What a card's audio marks play, by number. */
export interface CardSounds {
  question: SoundSource[];
  answer: SoundSource[];
  /** Whether the options of the card's deck play audio when a side is shown. */
  autoplay: boolean;
}

/** What showing a card needs. */
export interface CardContent {
  cardId: number;
  /** The template's position in the note type, from 0. */
  ord: number;
  /** HTML as Anki renders it, starting with the note type's CSS. */
  question: string;
  answer: string;
  fields: Record<string, { value: string; order: number }>;
}

/** Raw AnkiConnect `cardsInfo` entry (only the fields the desktop reads). */
export interface AnkiCardInfo extends CardContent {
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
