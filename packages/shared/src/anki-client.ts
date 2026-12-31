import {
  AnkiConnectRequest,
  AnkiConnectResponse,
  AnkiConnectError,
  ANKI_CONNECT,
  ANKI_MESSAGES,
} from './index';

export interface NoteInfo {
  noteId: number;
  modelName: string;
  tags: string[];
  fields: Record<string, { value: string; order: number }>;
  cards: number[];
  /** Last edit in seconds; older AnkiConnect versions leave it out. */
  mod?: number;
}

/** Model as returned by AnkiConnect `findModelsByName` (subset used here). */
export interface AnkiModelDefinition {
  id: number;
  name: string;
  /** 0 = standard, 1 = cloze */
  type: number;
  flds: Array<{ name: string; ord: number }>;
  tmpls: Array<{ name: string; ord: number; qfmt: string; afmt: string }>;
  css: string;
}

export interface CardInfo {
  cardId: number;
  fields: Record<string, { value: string; order: number }>;
  fieldOrder: number;
  question: string;
  answer: string;
  modelName: string;
  ord: number;
  deckName: string;
  css: string;
  tags: string[];
  factor: number;
  interval: number;
  note: number;
  /** 0 = new, 1 = learning, 2 = review, 3 = relearn */
  type: 0 | 1 | 2 | 3;
  queue: number;
  due: number;
  reps: number;
  lapses: number;
  left: number;
  mod: number;
}

export interface DeckStats {
  deck_id: number;
  name: string;
  new_count: number;
  learn_count: number;
  review_count: number;
  total_in_deck: number;
}

export interface CardAnswer {
  cardId: number;
  /** 1 = Again, 2 = Hard, 3 = Good, 4 = Easy */
  ease: 1 | 2 | 3 | 4;
}

export interface AnkiConnectClientOptions {
  baseURL?: string;
  timeout?: number;
  logger?: {
    debug: (message: string, meta?: unknown) => void;
    info: (message: string, meta?: unknown) => void;
    warn: (message: string, meta?: unknown) => void;
    error: (message: string, meta?: unknown) => void;
  };
}

export class AnkiConnectClient {
  private baseURL: string;
  private timeout: number;
  private logger?: AnkiConnectClientOptions['logger'];

  constructor(options: AnkiConnectClientOptions = {}) {
    this.baseURL = options.baseURL || ANKI_CONNECT.DEFAULT_URL;
    this.timeout = options.timeout || ANKI_CONNECT.DEFAULT_TIMEOUT;
    this.logger = options.logger;
  }

  async request<T = unknown>(
    action: string,
    params: Record<string, unknown> = {},
    timeout = this.timeout
  ): Promise<T> {
    const requestData: AnkiConnectRequest = {
      action,
      version: ANKI_CONNECT.API_VERSION,
      params,
    };

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      this.logger?.debug('AnkiConnect request', { action, params });

      const response = await fetch(this.baseURL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestData),
        signal: controller.signal,
      });

      const data = (await response.json()) as AnkiConnectResponse;

      if (data.error) {
        throw new AnkiConnectError(`AnkiConnect error: ${data.error}`);
      }

      this.logger?.debug('AnkiConnect response', {
        action,
        result: data.result,
      });
      return data.result as T;
    } catch (error) {
      if (error instanceof AnkiConnectError) {
        throw error;
      }

      if (error instanceof DOMException && error.name === 'AbortError') {
        const msg = ANKI_MESSAGES.REQUEST_TIMEOUT;
        this.logger?.error(msg, { action });
        throw new AnkiConnectError(msg);
      }

      if (error instanceof TypeError) {
        const cause = (
          error as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException }
        ).cause;
        if (
          cause?.code === 'ECONNREFUSED' ||
          error.message.includes('ECONNREFUSED')
        ) {
          const msg = ANKI_MESSAGES.CANNOT_CONNECT_HINT;
          this.logger?.error(msg, { action });
          throw new AnkiConnectError(msg);
        }
      }

      const errorMessage =
        error instanceof Error ? error.message : String(error);
      this.logger?.error('AnkiConnect request failed', {
        action,
        error: errorMessage,
      });
      throw new AnkiConnectError(
        `Failed to communicate with Anki: ${errorMessage}`
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // Deck operations
  async getDeckNames(): Promise<string[]> {
    return this.request<string[]>('deckNames');
  }

  /**
   * The deck every collection has. It cannot be deleted or filtered, but it can
   * be renamed, so it is found by its ID.
   */
  async defaultDeckName(): Promise<string> {
    const decks = await this.request<Record<string, number>>('deckNamesAndIds');
    const found = Object.entries(decks).find(([, id]) => id === 1);
    if (!found) {
      throw new Error('Anki did not list its default deck');
    }
    return found[0];
  }

  async createDeck(name: string): Promise<number> {
    return this.request<number>('createDeck', { deck: name });
  }

  /**
   * Ensure a deck exists, creating it if necessary.
   * @returns true if the deck exists or was created, false otherwise
   */
  async ensureDeckExists(
    deckName: string,
    existingDecks: Set<string>
  ): Promise<boolean> {
    if (existingDecks.has(deckName)) {
      return true;
    }
    try {
      this.logger?.info(`Creating missing deck: ${deckName}`);
      await this.createDeck(deckName);
      existingDecks.add(deckName);
      return true;
    } catch (error) {
      this.logger?.error(`Failed to create deck: ${deckName}`, error);
      return false;
    }
  }

  async deleteDeck(name: string, cardsToo: boolean = true): Promise<void> {
    return this.request<void>('deleteDecks', { decks: [name], cardsToo });
  }

  // Note operations
  async addNote(
    deckName: string,
    modelName: string,
    fields: Record<string, string>,
    tags: string[] = []
  ): Promise<number> {
    return this.request<number>('addNote', {
      note: { deckName, modelName, fields, tags },
    });
  }

  async updateNoteFields(
    noteId: number,
    fields: Record<string, string>
  ): Promise<void> {
    return this.request<void>('updateNoteFields', {
      note: { id: noteId, fields },
    });
  }

  /** Replaces the given fields and, if given, all tags in one step. */
  async updateNote(note: {
    id: number;
    fields: Record<string, string>;
    tags?: string[];
  }): Promise<void> {
    await this.request('updateNote', { note });
  }

  async deleteNotes(noteIds: number[]): Promise<void> {
    return this.request<void>('deleteNotes', { notes: noteIds });
  }

  async addTags(noteIds: number[], tags: string): Promise<void> {
    return this.request<void>('addTags', { notes: noteIds, tags });
  }

  async removeTags(noteIds: number[], tags: string): Promise<void> {
    return this.request<void>('removeTags', { notes: noteIds, tags });
  }

  async canAddNotes(notes: Record<string, unknown>[]): Promise<boolean[]> {
    return this.request<boolean[]>('canAddNotes', { notes });
  }

  // Query operations
  async findNotes(query: string): Promise<number[]> {
    return this.request<number[]>('findNotes', { query });
  }

  async notesInfo(noteIds: number[]): Promise<NoteInfo[]> {
    return this.request<NoteInfo[]>('notesInfo', { notes: noteIds });
  }

  async findCards(query: string): Promise<number[]> {
    return this.request<number[]>('findCards', { query });
  }

  async cardsInfo(cardIds: number[]): Promise<CardInfo[]> {
    return this.request<CardInfo[]>('cardsInfo', { cards: cardIds });
  }

  async answerCards(answers: CardAnswer[]): Promise<boolean[]> {
    return this.request<boolean[]>('answerCards', { answers });
  }

  // Model operations
  async modelNames(): Promise<string[]> {
    return this.request<string[]>('modelNames');
  }

  async modelFieldNames(modelName: string): Promise<string[]> {
    return this.request<string[]>('modelFieldNames', { modelName });
  }

  /** Full model definitions (fields, templates, CSS) as Anki stores them. */
  async findModelsByName(modelNames: string[]): Promise<AnkiModelDefinition[]> {
    return this.request<AnkiModelDefinition[]>('findModelsByName', {
      modelNames,
    });
  }

  /** Creates a note type; fails if the name is already used. */
  async createModel(model: {
    modelName: string;
    inOrderFields: string[];
    css: string;
    isCloze: boolean;
    cardTemplates: Array<{ Name: string; Front: string; Back: string }>;
  }): Promise<unknown> {
    return this.request('createModel', model);
  }

  /** Moves cards to a deck, creating the deck if needed. */
  async changeDeck(cardIds: number[], deck: string): Promise<void> {
    return this.request<void>('changeDeck', { cards: cardIds, deck });
  }

  // Media
  /**
   * Stores base64 media. With `deleteExisting: false` Anki keeps an existing
   * file and may store under another name, so callers check the returned name.
   */
  async storeMediaFile(
    filename: string,
    data: string,
    deleteExisting: boolean
  ): Promise<string> {
    return this.request<string>('storeMediaFile', {
      filename,
      data,
      deleteExisting,
    });
  }

  /** Base64 file contents, or false when the media file does not exist. */
  async retrieveMediaFile(filename: string): Promise<string | false> {
    return this.request<string | false>('retrieveMediaFile', { filename });
  }

  /** Every file in the media folder. */
  async mediaFileNames(): Promise<string[]> {
    return this.request<string[]>('getMediaFilesNames', { pattern: '*' });
  }

  /** The media folder, on the computer where Anki runs. */
  async mediaFolder(): Promise<string> {
    return this.request<string>('getMediaDirPath');
  }

  /** Moves a file to Anki's media trash. Does nothing if it does not exist. */
  async deleteMediaFile(filename: string): Promise<void> {
    await this.request<null>('deleteMediaFile', { filename });
  }

  // Capabilities
  async version(): Promise<number> {
    return this.request<number>('version');
  }

  /** The subset of `actions` this AnkiConnect supports (via apiReflect). */
  async supportedActions(actions: string[]): Promise<string[]> {
    const result = await this.request<{ actions: string[] }>('apiReflect', {
      scopes: ['actions'],
      actions,
    });
    return result.actions;
  }

  // Utilities
  async ping(): Promise<boolean> {
    try {
      await this.request('version');
      return true;
    } catch {
      return false;
    }
  }

  async getDeckStats(decks: string[]): Promise<Record<string, DeckStats>> {
    return this.request<Record<string, DeckStats>>('getDeckStats', { decks });
  }

  async sync(): Promise<void> {
    return this.request<void>('sync');
  }

  /** Imports with scheduling, and updates notes only if the file is newer. */
  async importPackage(path: string): Promise<boolean> {
    return this.request<boolean>(
      'importPackage',
      { path },
      Math.max(this.timeout, ANKI_CONNECT.PACKAGE_TIMEOUT)
    );
  }

  /** Opens Anki's import dialog; the user decides there. */
  async importFileInAnki(path: string): Promise<void> {
    await this.request('guiImportFile', { path });
  }

  async exportPackage(
    deck: string,
    path: string,
    includeSched: boolean = false
  ): Promise<boolean> {
    return this.request<boolean>(
      'exportPackage',
      { deck, path, includeSched },
      Math.max(this.timeout, ANKI_CONNECT.PACKAGE_TIMEOUT)
    );
  }
}
