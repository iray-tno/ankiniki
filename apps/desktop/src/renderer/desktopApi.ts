import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { ask, message } from '@tauri-apps/plugin-dialog';
import type { UndoPlan } from '@ankiniki/shared';
import type {
  AnkiNote,
  AppSettings,
  ArchiveExport,
  ArchiveImport,
  ArchivePreview,
  DeckBackup,
  ImportMode,
  LocalCard,
  LocalDeck,
  LocalImport,
  LocalStudy,
  NoteEdit,
  RecordedUpdate,
  RestoreAnswer,
  RestorePreview,
  StudyCards,
  UpdateUndo,
} from './types';

export const isTauri = (): boolean => {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
};

/**
 * Calls a Tauri command that talks to AnkiConnect. Anki operations have no
 * browser fallback: the plain Vite preview cannot reach AnkiConnect (CORS).
 */
async function ankiCommand<T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (!isTauri()) {
    throw new Error(
      'Anki operations need the Tauri app. Run `mise exec -- npm run dev -w apps/desktop`.'
    );
  }
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    // Rust commands reject with a plain string message.
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/** Local time for file names, as in `2026-12-24_130509`. */
function backupStamp(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '');
}

/** The time and time zone, which decide what is due today. */
const clock = () => ({
  now: Date.now(),
  utcOffset: -new Date().getTimezoneOffset(),
});

const STORAGE_KEY = 'ankiniki-settings';
export const DEFAULT_SETTINGS: AppSettings = {
  ankiConnectUrl: 'http://localhost:8765',
  theme: 'system',
  studySessionSize: 20,
};

export const desktopApi = {
  /**
   * Native dialogs. `window.confirm`/`alert` are not reliable in every Tauri
   * webview (WKWebView ignores them), so use the dialog plugin when available.
   */
  dialog: {
    confirm: (text: string, title = 'Ankiniki'): Promise<boolean> =>
      isTauri()
        ? ask(text, { title, kind: 'warning' })
        : Promise.resolve(window.confirm(text)),
    message: async (
      text: string,
      kind: 'info' | 'error' = 'info',
      title = 'Ankiniki'
    ): Promise<void> => {
      if (isTauri()) {
        await message(text, { title, kind });
        return;
      }
      window.alert(text);
    },
  },
  anki: {
    /** AnkiConnect version; pass `url` to test an unsaved URL. */
    version: (url?: string): Promise<number> =>
      ankiCommand('anki_version', { url }),
    listDecks: (): Promise<string[]> => ankiCommand('list_decks'),
    createDeck: (name: string): Promise<number> =>
      ankiCommand('create_deck', { name }),
    deleteDeck: (name: string, deleteCards = false): Promise<void> =>
      ankiCommand('delete_deck', { name, deleteCards }),
    addCard: (note: {
      deckName: string;
      modelName: string;
      fields: Record<string, string>;
      tags?: string[];
    }): Promise<{ noteId: number }> => ankiCommand('add_card', note),
    /** Due cards, then new cards within the deck's daily limit. */
    studyCards: (deck: string, limit: number): Promise<StudyCards> =>
      ankiCommand('study_cards', { deck, limit }),
    /** Returns when the card is due again today, in ms, if it is in learning. */
    answerCard: (cardId: number, ease: 1 | 2 | 3 | 4): Promise<number | null> =>
      ankiCommand('answer_card', { cardId, ease }),
    /** Base64 contents of a file in Anki's media folder; null when missing. */
    cardMedia: (name: string): Promise<string | null> =>
      ankiCommand('card_media', { name }),
    /** Notes matching an Anki search, newest first; an empty deck means all. */
    searchNotes: (
      deck: string,
      query: string,
      offset: number,
      limit: number
    ): Promise<{ notes: AnkiNote[]; total: number }> =>
      ankiCommand('search_notes', { deck: deck || null, query, offset, limit }),
    /** Returns the note as stored. Refused if it changed since it was loaded. */
    editNote: (noteId: number, edit: NoteEdit): Promise<AnkiNote> =>
      ankiCommand('edit_note', { noteId, edit }),
    sync: (): Promise<void> => ankiCommand('sync_anki'),
    /** Asks where to save and exports the deck; null when cancelled. */
    exportArchive: (deck: string): Promise<ArchiveExport | null> =>
      ankiCommand('export_archive', {
        deck,
        createdAt: new Date().toISOString(),
      }),
    /** Asks for a folder and backs up the deck there; null when cancelled. */
    backUpDeck: (deck: string): Promise<DeckBackup[] | null> =>
      ankiCommand('back_up_deck', { deck, stamp: backupStamp() }),
    /** The same for the decks of the notes a previewed archive would change. */
    backUpPreviewedNotes: (id: number): Promise<DeckBackup[] | null> =>
      ankiCommand('back_up_previewed_notes', { id, stamp: backupStamp() }),
    /** Asks for an `.apkg` and reads what it would bring back; null when cancelled. */
    previewRestore: (): Promise<RestorePreview | null> =>
      ankiCommand('preview_restore'),
    applyRestore: (id: number): Promise<RestoreAnswer> =>
      ankiCommand('apply_restore', { id }),
    openRestoreInAnki: (id: number): Promise<void> =>
      ankiCommand('open_restore_in_anki', { id }),
    /** Asks for an archive and plans its import; null when cancelled. */
    previewArchiveImport: (mode: ImportMode): Promise<ArchivePreview | null> =>
      ankiCommand('preview_archive_import', { mode }),
    /** Plans a previewed archive again. After an error the old one still holds. */
    replanArchiveImport: (
      id: number,
      mode: ImportMode
    ): Promise<ArchivePreview> =>
      ankiCommand('replan_archive_import', { id, mode }),
    /** Writes a previewed archive to Anki. An error means nothing was written. */
    applyArchiveImport: (id: number): Promise<ArchiveImport> =>
      ankiCommand('apply_archive_import', {
        id,
        now: new Date().toISOString(),
      }),
    /** Updates of existing notes made here or with the CLI, newest first. */
    listUpdates: (): Promise<RecordedUpdate[]> => ankiCommand('list_updates'),
    previewUpdateUndo: (id: string): Promise<UndoPlan> =>
      ankiCommand('preview_update_undo', { id }),
    /** Undoes the update if Anki still gives the plan that was shown. */
    undoUpdate: (id: string, plan: UndoPlan): Promise<UpdateUndo> =>
      ankiCommand('undo_update', { id, plan, now: new Date().toISOString() }),
  },
  /** The collection on this computer, which works without Anki. */
  local: {
    decks: (): Promise<LocalDeck[]> =>
      ankiCommand('local_decks', { clock: clock() }),
    /** Asks for an exchange archive and adds it; null when cancelled. */
    import: (): Promise<LocalImport | null> => ankiCommand('local_import'),
    next: (deck: string): Promise<LocalStudy> =>
      ankiCommand('local_next', { deck, clock: clock() }),
    /** `event` identifies the answer: sending it again counts once. */
    answer: (
      event: string,
      card: LocalCard,
      rating: 1 | 2 | 3 | 4,
      takenMs: number
    ): Promise<void> =>
      ankiCommand('local_answer', {
        event,
        cardId: card.cardId,
        version: card.version,
        rating,
        takenMs: Math.min(Math.round(takenMs), 3_600_000),
        clock: clock(),
      }),
    media: (cardId: number, name: string): Promise<string | null> =>
      ankiCommand('local_media', { cardId, name }),
    /** Asks where to save a copy; null when cancelled. */
    backUp: (): Promise<string | null> =>
      ankiCommand('local_back_up', {
        name: `ankiniki-local-${backupStamp()}.db`,
      }),
  },
  settings: {
    get: async (): Promise<AppSettings> => {
      if (isTauri()) {
        return invoke<AppSettings>('get_settings');
      }
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw
          ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) }
          : DEFAULT_SETTINGS;
      } catch {
        return DEFAULT_SETTINGS;
      }
    },
    set: async (settings: Partial<AppSettings>): Promise<void> => {
      if (isTauri()) {
        await invoke('set_settings', { newSettings: settings });
        return;
      }
      try {
        const current = await desktopApi.settings.get();
        const merged = { ...current, ...settings };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      } catch {
        // Ignore fallback storage write error
      }
    },
  },
  menu: {
    onNewCard: (callback: () => void): Promise<UnlistenFn> => {
      if (isTauri()) {
        return listen('menu-new-card', callback);
      }
      return Promise.resolve(() => {});
    },
    onReview: (callback: () => void): Promise<UnlistenFn> => {
      if (isTauri()) {
        return listen('menu-review', callback);
      }
      return Promise.resolve(() => {});
    },
    onSync: (callback: () => void): Promise<UnlistenFn> => {
      if (isTauri()) {
        return listen('menu-sync', callback);
      }
      return Promise.resolve(() => {});
    },
    onAbout: (callback: () => void): Promise<UnlistenFn> => {
      if (isTauri()) {
        return listen('menu-about', callback);
      }
      return Promise.resolve(() => {});
    },
  },
};
