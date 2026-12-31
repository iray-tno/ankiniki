import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import type { AnkiModelDefinition, CardInfo, NoteInfo } from '../anki-client';
import {
  buildExchangeArchiveFiles,
  readExchangeArchiveFiles,
  type ExchangeArchive,
  type ExchangeArchiveInput,
} from '../anki-exchange-archive';

export const sha256 = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');
const fixtureDir = new URL(
  '../../../../docs/examples/exchange/basic-archive/',
  import.meta.url
);
export const fixture = JSON.parse(
  readFileSync(new URL('input.json', fixtureDir), 'utf8')
) as Omit<ExchangeArchiveInput, 'media'> & {
  mediaFiles: Record<string, string>;
};

export function archive(): ExchangeArchive {
  const { mediaFiles, ...rest } = structuredClone(fixture);
  return readExchangeArchiveFiles(
    buildExchangeArchiveFiles(
      {
        ...rest,
        media: Object.entries(mediaFiles).map(([name, path]) => ({
          name,
          bytes: new Uint8Array(readFileSync(new URL(path, fixtureDir))),
        })),
      },
      sha256
    ),
    sha256
  );
}

/** The shared fixtures, which the Rust core is tested with as well. */
export const exchange = new URL('../', fixtureDir);

/** A recorded collection for planning. It answers read actions only. */
export function importScenario(name: string) {
  const scenario = JSON.parse(
    readFileSync(new URL(`import-plans/${name}.json`, exchange), 'utf8')
  ) as {
    archive: string;
    target: {
      models: AnkiModelDefinition[];
      media: Record<string, string>;
      decks: string[];
      refusedNoteIds: number[];
    };
  };
  const { models, media, decks, refusedNoteIds } = scenario.target;
  const files = new Map<string, Uint8Array>();
  const expectedDir = new URL(`${scenario.archive}/expected/`, exchange);
  const read = (path: string) =>
    files.set(path, readFileSync(new URL(path, expectedDir)));
  read('manifest.json');
  const manifest = JSON.parse(
    Buffer.from(files.get('manifest.json')!).toString('utf8')
  ) as ExchangeArchive['manifest'];
  manifest.files.forEach(file => read(file.path));
  const source = readExchangeArchiveFiles(files, sha256);

  const refused = source.notes
    .filter(n => refusedNoteIds.includes(n.noteId))
    .map(n => JSON.stringify(n.fields));
  if (refused.length !== refusedNoteIds.length) {
    throw new Error(`${name} refuses notes that are not in the archive`);
  }
  const anki = {
    supportedActions: vi.fn(async (actions: string[]) => actions),
    getDeckNames: vi.fn(async () => decks),
    defaultDeckName: vi.fn(async () => 'Default'),
    modelNames: vi.fn(async () => models.map(m => m.name)),
    findModelsByName: vi.fn(async (names: string[]) =>
      models.filter(m => names.includes(m.name))
    ),
    retrieveMediaFile: vi.fn(async (file: string) =>
      file in media
        ? readFileSync(new URL(media[file], exchange)).toString('base64')
        : (false as const)
    ),
    canAddNotes: vi.fn(async (notes: Record<string, unknown>[]) =>
      notes.map(note => !refused.includes(JSON.stringify(note.fields)))
    ),
  };
  return { archive: source, anki };
}

interface ModelInput {
  modelName: string;
  inOrderFields: string[];
  css: string;
  isCloze: boolean;
  cardTemplates: Array<{ Name: string; Front: string; Back: string }>;
}

/**
 * A small stateful AnkiConnect: models, decks, media, notes and cards, with
 * card generation (one card per template, or one per cloze number) and
 * first-field duplicate checks per model.
 */
export function fakeAnki() {
  const models: AnkiModelDefinition[] = [];
  const decks = new Set(['Default']);
  const media = new Map<string, string>();
  const notes = new Map<
    number,
    {
      modelName: string;
      fields: Record<string, string>;
      tags: string[];
      cards: number[];
      mod: number;
    }
  >();
  const cards = new Map<
    number,
    { note: number; ord: number; deckName: string }
  >();
  let nextId = 1;

  const firstField = (modelName: string, fields: Record<string, string>) => {
    const model = models.find(m => m.name === modelName)!;
    const first = [...model.flds].sort((a, b) => a.ord - b.ord)[0].name;
    return fields[first] ?? '';
  };
  const isDuplicate = (modelName: string, fields: Record<string, string>) =>
    [...notes.values()].some(
      n =>
        n.modelName === modelName &&
        firstField(modelName, n.fields) === firstField(modelName, fields)
    );

  const anki = {
    supportedActions: vi.fn(async (actions: string[]) => actions),
    getDeckNames: vi.fn(async () => [...decks]),
    defaultDeckName: vi.fn(async () => 'Default'),
    modelNames: vi.fn(async () => models.map(m => m.name)),
    findModelsByName: vi.fn(async (names: string[]) =>
      structuredClone(models.filter(m => names.includes(m.name)))
    ),
    retrieveMediaFile: vi.fn(
      async (name: string) => media.get(name) ?? (false as const)
    ),
    canAddNotes: vi.fn(async (input: Record<string, unknown>[]) =>
      input.map(
        n =>
          // AnkiConnect also refuses a deck that does not exist.
          decks.has(n.deckName as string) &&
          !isDuplicate(
            n.modelName as string,
            n.fields as Record<string, string>
          )
      )
    ),
    createModel: vi.fn(async (model: ModelInput): Promise<unknown> => {
      if (models.some(m => m.name === model.modelName)) {
        throw new Error('Model name already exists');
      }
      models.push({
        id: nextId++,
        name: model.modelName,
        type: model.isCloze ? 1 : 0,
        flds: model.inOrderFields.map((name, ord) => ({ name, ord })),
        tmpls: model.cardTemplates.map((t, ord) => ({
          name: t.Name,
          ord,
          qfmt: t.Front,
          afmt: t.Back,
        })),
        css: model.css,
      });
      return {};
    }),
    createDeck: vi.fn(async (name: string) => {
      decks.add(name);
      return nextId++;
    }),
    storeMediaFile: vi.fn(
      async (filename: string, data: string, deleteExisting: boolean) => {
        if (media.has(filename) && !deleteExisting) {
          const renamed = `${filename}-1`;
          media.set(renamed, data);
          return renamed;
        }
        media.set(filename, data);
        return filename;
      }
    ),
    addNote: vi.fn(
      async (
        deckName: string,
        modelName: string,
        fields: Record<string, string>,
        tags: string[] = []
      ) => {
        const model = models.find(m => m.name === modelName);
        if (!model) {
          throw new Error(`model was not found: ${modelName}`);
        }
        if (isDuplicate(modelName, fields)) {
          throw new Error('cannot create note because it is a duplicate');
        }
        const ords =
          model.type === 1
            ? [
                ...new Set(
                  [
                    ...Object.values(fields)
                      .join('')
                      .matchAll(/\{\{c(\d+)::/g),
                  ].map(m => Number(m[1]) - 1)
                ),
              ].sort((a, b) => a - b)
            : model.tmpls.map(t => t.ord);
        const noteId = nextId++;
        const cardIds = ords.map(ord => {
          const cardId = nextId++;
          cards.set(cardId, { note: noteId, ord, deckName });
          return cardId;
        });
        notes.set(noteId, {
          modelName,
          fields: { ...fields },
          tags: [...tags],
          cards: cardIds,
          mod: 0,
        });
        decks.add(deckName);
        return noteId;
      }
    ),
    findNotes: vi.fn(async (query: string) => {
      const [, prefix] = /^"ContentId:(.*)\*"$/.exec(query) ?? [];
      return [...notes]
        .filter(([, n]) =>
          prefix === undefined
            ? query.replace(/\\(.)/g, '$1') === `"note:${n.modelName}"`
            : n.fields.ContentId?.startsWith(prefix.replace(/\\(.)/g, '$1'))
        )
        .map(([id]) => id);
    }),
    notesInfo: vi.fn(async (ids: number[]) =>
      ids.map(id => {
        const note = notes.get(id);
        if (!note) {
          return {} as NoteInfo;
        }
        const fields = Object.entries(note.fields).map(
          ([name, value], order) => [name, { value, order }] as const
        );
        return {
          ...structuredClone(note),
          noteId: id,
          fields: Object.fromEntries(fields),
        };
      })
    ),
    updateNoteFields: vi.fn(
      async (id: number, fields: Record<string, string>) => {
        Object.assign(notes.get(id)!.fields, fields);
      }
    ),
    updateNote: vi.fn(
      async (edit: {
        id: number;
        fields: Record<string, string>;
        tags?: string[];
      }) => {
        const note = notes.get(edit.id)!;
        Object.assign(note.fields, edit.fields);
        note.tags = [...(edit.tags ?? note.tags)];
      }
    ),
    addTags: vi.fn(async (ids: number[], tags: string) => {
      ids.forEach(id => notes.get(id)!.tags.push(...tags.split(' ')));
    }),
    cardsInfo: vi.fn(async (ids: number[]) =>
      ids.map(id => ({ cardId: id, ...cards.get(id)! }) as unknown as CardInfo)
    ),
    changeDeck: vi.fn(async (ids: number[], deck: string) => {
      decks.add(deck);
      ids.forEach(id => (cards.get(id)!.deckName = deck));
    }),
  };
  return { anki, state: { models, decks, media, notes, cards } };
}
