import type {
  ExchangeImportPlan,
  ExchangeImportResult,
} from '@ankiniki/shared';

/** What importing an exchange archive would do, planned by the Rust core. */
export interface ArchivePreview {
  /** Passed back to import exactly what was shown. */
  id: number;
  fileName: string;
  createdAt: string;
  generator: string;
  sourceDecks: string[];
  plan: ExchangeImportPlan;
}

export interface ArchiveExport {
  fileName: string;
  notes: number;
  cards: number;
  models: number;
  media: number;
}

export type ArchiveImport =
  | { status: 'applied'; result: ExchangeImportResult }
  /** Something changed since the preview; nothing was written. */
  | { status: 'changed'; preview: ArchivePreview };

export type Theme = 'light' | 'dark' | 'system';

export interface AppSettings {
  ankiConnectUrl: string;
  theme: Theme;
  /** Cards loaded per study session (1-100). */
  studySessionSize: number;
}

/** Raw AnkiConnect `cardsInfo` entry (only the fields the desktop reads). */
export interface AnkiCardInfo {
  cardId: number;
  fields: Record<string, { value: string; order: number }>;
  tags?: string[];
  /** 0 is a new card. */
  type?: number;
}

export interface StudyCards {
  cards: AnkiCardInfo[];
  /** Available today, before applying the session size. */
  due: number;
  new: number;
}
