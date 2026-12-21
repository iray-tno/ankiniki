import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { AnkiModelDefinition, CardInfo, NoteInfo } from '../anki-client';
import {
  buildExchangeArchiveFiles,
  readExchangeArchiveFiles,
  type ExchangeArchive,
  type ExchangeArchiveInput,
} from '../anki-exchange-archive';
import {
  EXCHANGE_APPLY_ACTIONS,
  applyExchangeArchiveImport,
} from '../anki-exchange-apply';
import { planExchangeArchiveImport } from '../anki-exchange-plan';

const sha256 = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');
const fixtureDir = new URL(
  '../../../../docs/examples/exchange/basic-archive/',
  import.meta.url
);
const fixture = JSON.parse(
  readFileSync(new URL('input.json', fixtureDir), 'utf8')
) as Omit<ExchangeArchiveInput, 'media'> & {
  mediaFiles: Record<string, string>;
};

function archive(): ExchangeArchive {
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
function fakeAnki() {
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
        notes.set(noteId, { modelName, fields, tags, cards: cardIds });
        decks.add(deckName);
        return noteId;
      }
    ),
    notesInfo: vi.fn(async (ids: number[]) =>
      ids.map(id => ({ noteId: id, ...notes.get(id)! }) as unknown as NoteInfo)
    ),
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

describe('applying an archive import', () => {
  it('writes models, decks, media, notes and card decks to an empty Anki', async () => {
    const source = archive();
    const { anki, state } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);
    const result = await applyExchangeArchiveImport(source, plan, anki);

    expect(result.failure).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(result.modelsCreated).toEqual(fixture.models.map(m => m.name));
    expect(result.decksCreated).toEqual([
      'Programming::Basics',
      'Programming::Memory',
      'Programming::Rust',
      'Review::Reversed',
    ]);
    expect(result.mediaStored.sort()).toEqual([
      '_code.css',
      'cue.wav',
      'diagram.svg',
    ]);
    expect(result.notesAdded.map(n => n.sourceNoteId)).toEqual(
      fixture.notes.map(n => n.noteId)
    );
    expect(result.cardsMoved).toBe(1);

    // Raw fields and tags are written unchanged.
    for (const { sourceNoteId, noteId } of result.notesAdded) {
      const written = state.notes.get(noteId)!;
      const original = fixture.notes.find(n => n.noteId === sourceNoteId)!;
      expect(written.fields).toEqual(original.fields);
      expect(written.tags).toEqual(original.tags);
    }
    // Every card ends up in its archived deck.
    const decksByNoteOrd = [...state.cards.values()]
      .map(card => {
        const source = result.notesAdded.find(n => n.noteId === card.note)!;
        return `${source.sourceNoteId}/${card.ord}=${card.deckName}`;
      })
      .sort();
    expect(decksByNoteOrd).toEqual(
      fixture.cards.map(c => `${c.noteId}/${c.ord}=${c.deckName}`).sort()
    );
    // Media bytes round-trip and nothing was overwritten.
    for (const entry of source.media) {
      expect(
        sha256(
          new Uint8Array(Buffer.from(state.media.get(entry.name)!, 'base64'))
        )
      ).toBe(entry.sha256);
    }
    expect(
      anki.storeMediaFile.mock.calls.every(call => call[2] === false)
    ).toBe(true);
    // Created models match the archive exactly, so a new plan sees them as identical.
    const again = await planExchangeArchiveImport(source, anki, sha256);
    expect(again.models.every(m => m.action === 'match')).toBe(true);
    expect(again.media.every(m => m.action === 'skip-identical')).toBe(true);
    expect(again.summary.notesBlocked).toBe(3);
  });

  it('refuses a plan that cannot apply, and unsupported AnkiConnect, before writing', async () => {
    const source = archive();
    const { anki } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);

    await expect(
      applyExchangeArchiveImport(source, { ...plan, canApply: false }, anki)
    ).rejects.toThrow(/cannot be applied/);

    anki.supportedActions.mockImplementation(async (actions: string[]) =>
      actions.filter(a => a !== 'changeDeck')
    );
    await expect(
      applyExchangeArchiveImport(source, plan, anki)
    ).rejects.toThrow(/cannot apply an archive import[\s\S]*changeDeck/);
    expect(anki.supportedActions).toHaveBeenLastCalledWith([
      ...EXCHANGE_APPLY_ACTIONS,
    ]);
    expect(anki.createModel).not.toHaveBeenCalled();
    expect(anki.addNote).not.toHaveBeenCalled();
  });

  it('stops at the first failed write and reports what was written', async () => {
    const source = archive();
    const { anki } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);
    const addNote = anki.addNote.getMockImplementation()!;
    anki.addNote.mockImplementation(async (deck, model, fields, tags) => {
      if (model === 'Cloze') {
        throw new Error('collection is not available');
      }
      return addNote(deck, model, fields, tags);
    });

    const result = await applyExchangeArchiveImport(source, plan, anki);
    expect(result.failure).toEqual({
      step: 'note',
      item: 'note 1700000000002',
      message: 'collection is not available',
    });
    expect(result.modelsCreated).toHaveLength(3);
    expect(result.mediaStored).toHaveLength(3);
    expect(result.notesAdded.map(n => n.sourceNoteId)).toEqual([1700000000001]);
    expect(anki.addNote).toHaveBeenCalledTimes(2);
  });

  it('fails instead of storing media under another name', async () => {
    const source = archive();
    const { anki, state } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);
    // A file with the same name appears after planning.
    state.media.set('diagram.svg', Buffer.from('<svg/>').toString('base64'));

    const result = await applyExchangeArchiveImport(source, plan, anki);
    expect(result.failure).toMatchObject({
      step: 'media',
      item: 'diagram.svg',
      message: expect.stringContaining('diagram.svg-1'),
    });
    expect(result.notesAdded).toEqual([]);
  });

  it('warns when Anki generates different cards than the archive', async () => {
    const source = archive();
    // The archive says the cloze note has a third card that Anki will not generate.
    source.cards.push({
      cardId: 1700000001006,
      noteId: 1700000000002,
      ord: 2,
      deckName: 'Programming::Memory',
    });
    const { anki } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);
    const result = await applyExchangeArchiveImport(source, plan, anki);
    expect(result.failure).toBeUndefined();
    expect(result.warnings).toEqual([
      'note 1700000000002: Anki generated card ordinals [0, 1], archive has [0, 1, 2]',
    ]);
  });
});
