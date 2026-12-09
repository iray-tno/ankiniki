export type Theme = 'light' | 'dark' | 'system';

export interface AppSettings {
  ankiConnectUrl: string;
  theme: Theme;
  /** Due cards loaded per study session (1-100). */
  studySessionSize: number;
}

/** Raw AnkiConnect `cardsInfo` entry (only the fields the desktop reads). */
export interface AnkiCardInfo {
  cardId: number;
  fields: Record<string, { value: string; order: number }>;
  tags?: string[];
}

export interface DueCards {
  cards: AnkiCardInfo[];
  total: number;
}
