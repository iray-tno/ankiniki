import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { AnkiModelDefinition, CardInfo, NoteInfo } from '../anki-client';
import {
  buildExchangeArchiveFiles,
  readExchangeArchiveFiles,
  ExchangeArchiveError,
  type ExchangeArchiveInput,
} from '../anki-exchange-archive';
import {
  EXCHANGE_EXPORT_ACTIONS,
  collectExchangeArchiveInput,
  type ExchangeArchiveSource,
} from '../anki-exchange-collect';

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
const mediaBytes = Object.fromEntries(
  Object.entries(fixture.mediaFiles).map(([name, path]) => [
    name,
    readFileSync(new URL(path, fixtureDir)),
  ])
);

/** A fake AnkiConnect holding the fixture collection. */
function fakeAnki(overrides: Partial<ExchangeArchiveSource> = {}) {
  const cards: CardInfo[] = fixture.cards.map(card => ({
    cardId: card.cardId,
    note: card.noteId,
    ord: card.ord,
    deckName: card.deckName,
    modelName: fixture.notes.find(n => n.noteId === card.noteId)!.modelName,
  })) as CardInfo[];
  const notes: NoteInfo[] = fixture.notes.map(note => ({
    noteId: note.noteId,
    modelName: note.modelName,
    tags: note.tags,
    fields: Object.fromEntries(
      // Deliberately reversed key order: the archive must not depend on it.
      Object.entries(note.fields)
        .reverse()
        .map(([name, value], i, all) => [
          name,
          { value, order: all.length - 1 - i },
        ])
    ),
    cards: fixture.cards
      .filter(c => c.noteId === note.noteId)
      .map(c => c.cardId),
  }));
  const models: AnkiModelDefinition[] = fixture.models.map((model, id) => ({
    id: id + 1,
    name: model.name,
    type: model.kind === 'cloze' ? 1 : 0,
    flds: model.fields.map((name, ord) => ({ name, ord })).reverse(),
    tmpls: model.templates.map((t, ord) => ({
      name: t.name,
      ord,
      qfmt: t.front,
      afmt: t.back,
    })),
    css: model.css,
  }));
  const client = {
    version: vi.fn(async () => 6),
    supportedActions: vi.fn(async (actions: string[]) => actions),
    findCards: vi.fn(async (query: string) => {
      const deck = /^deck:"(.*)"/.exec(query)![1];
      return cards
        .filter(c => c.deckName === deck || c.deckName.startsWith(`${deck}::`))
        .map(c => c.cardId);
    }),
    cardsInfo: vi.fn(async (ids: number[]) =>
      cards.filter(c => ids.includes(c.cardId))
    ),
    notesInfo: vi.fn(async (ids: number[]) =>
      notes.filter(n => ids.includes(n.noteId))
    ),
    findModelsByName: vi.fn(async (names: string[]) =>
      models.filter(m => names.includes(m.name))
    ),
    retrieveMediaFile: vi.fn(async (name: string) =>
      name in mediaBytes
        ? Buffer.from(mediaBytes[name]).toString('base64')
        : (false as const)
    ),
    ...overrides,
  };
  return client;
}

const options = {
  deck: 'Programming',
  createdAt: '2026-12-21T09:00:00Z',
  generator: { name: 'test', version: '1' },
};

describe('collecting an exchange archive from AnkiConnect', () => {
  it('includes every card of selected notes, even in other decks', async () => {
    const client = fakeAnki();
    const input = await collectExchangeArchiveInput(client, options);
    expect(input.cards.map(c => [c.cardId, c.deckName]).sort()).toEqual(
      fixture.cards.map(c => [c.cardId, c.deckName]).sort()
    );
    // The reversed card in Review::Reversed was fetched separately.
    expect(client.cardsInfo).toHaveBeenLastCalledWith([1700000001002]);
  });

  it('produces an archive equal to the fixture', async () => {
    const input = await collectExchangeArchiveInput(fakeAnki(), options);
    const archive = readExchangeArchiveFiles(
      buildExchangeArchiveFiles(input, sha256),
      sha256
    );
    expect(archive.models).toEqual(
      [...fixture.models].sort((a, b) => (a.name < b.name ? -1 : 1))
    );
    expect(archive.notes).toEqual(fixture.notes);
    expect(archive.manifest.source).toEqual({
      kind: 'ankiconnect',
      ankiConnectVersion: 6,
      decks: ['Programming'],
    });
    expect(archive.media.map(m => m.name)).toEqual([
      '_code.css',
      'cue.wav',
      'diagram.svg',
    ]);
    for (const entry of archive.media) {
      expect(Buffer.from(archive.mediaBytes.get(entry.path)!)).toEqual(
        mediaBytes[entry.name]
      );
    }
  });

  it('combines the deck with an extra query and escapes quotes', async () => {
    const client = fakeAnki();
    await collectExchangeArchiveInput(client, {
      ...options,
      query: 'tag:cloze',
    });
    expect(client.findCards).toHaveBeenCalledWith(
      'deck:"Programming" (tag:cloze)'
    );
    const quoted = fakeAnki({ findCards: vi.fn(async () => []) });
    await expect(
      collectExchangeArchiveInput(quoted, { ...options, deck: 'A "B"' })
    ).rejects.toThrow('No cards match deck:"A \\"B\\""');
  });

  it('stops before reading data when actions are unsupported', async () => {
    const client = fakeAnki({
      supportedActions: vi.fn(async (actions: string[]) =>
        actions.filter(a => a !== 'findModelsByName')
      ),
    });
    await expect(collectExchangeArchiveInput(client, options)).rejects.toThrow(
      /Update the AnkiConnect add-on[\s\S]*findModelsByName/
    );
    expect(client.findCards).not.toHaveBeenCalled();
    expect(client.supportedActions).toHaveBeenCalledWith([
      ...EXCHANGE_EXPORT_ACTIONS,
    ]);
  });

  it('lists every missing media file', async () => {
    const client = fakeAnki({
      retrieveMediaFile: vi.fn(async () => false as const),
    });
    const error = await collectExchangeArchiveInput(client, options).catch(
      e => e
    );
    expect(error).toBeInstanceOf(ExchangeArchiveError);
    expect(error.issues).toEqual(['_code.css', 'cue.wav', 'diagram.svg']);
  });

  it('fails when notes disappear between requests', async () => {
    const client = fakeAnki({ notesInfo: vi.fn(async () => []) });
    await expect(collectExchangeArchiveInput(client, options)).rejects.toThrow(
      /Notes disappeared during export/
    );
  });
});
