export interface AppSettings {
  ankiConnectUrl: string;
  theme: string;
  autoSync: boolean;
  newCardsPerDay: number;
  reviewCardsPerDay: number;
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
