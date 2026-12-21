import type {
  AnkiConnectClient,
  AnkiModelDefinition,
  CardInfo,
  NoteInfo,
} from './anki-client';
import {
  ExchangeArchiveError,
  collectArchiveMediaReferences,
  type ExchangeArchiveInput,
  type ExchangeCard,
  type ExchangeModel,
  type ExchangeNote,
} from './anki-exchange-archive';

/** AnkiConnect actions the archive export needs. */
export const EXCHANGE_EXPORT_ACTIONS = [
  'findCards',
  'cardsInfo',
  'notesInfo',
  'findModelsByName',
  'retrieveMediaFile',
] as const;

export type ExchangeArchiveSource = Pick<
  AnkiConnectClient,
  | 'version'
  | 'supportedActions'
  | 'findCards'
  | 'cardsInfo'
  | 'notesInfo'
  | 'findModelsByName'
  | 'retrieveMediaFile'
>;

export interface CollectExchangeArchiveOptions {
  deck: string;
  /** Extra Anki search terms, combined with the deck. */
  query?: string;
  createdAt: string;
  generator: ExchangeArchiveInput['generator'];
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toExchangeModel(model: AnkiModelDefinition): ExchangeModel {
  return {
    name: model.name,
    kind: model.type === 1 ? 'cloze' : 'standard',
    fields: [...model.flds].sort((a, b) => a.ord - b.ord).map(f => f.name),
    templates: [...model.tmpls]
      .sort((a, b) => a.ord - b.ord)
      .map(t => ({ name: t.name, front: t.qfmt, back: t.afmt })),
    css: model.css,
  };
}

function toExchangeNote(note: NoteInfo): ExchangeNote {
  return {
    noteId: note.noteId,
    modelName: note.modelName,
    tags: [...note.tags],
    fields: Object.fromEntries(
      Object.entries(note.fields).map(([name, field]) => [name, field.value])
    ),
  };
}

function toExchangeCard(card: CardInfo): ExchangeCard {
  return {
    cardId: card.cardId,
    noteId: card.note,
    ord: card.ord,
    deckName: card.deckName,
  };
}

/**
 * Reads everything an archive needs from AnkiConnect. The unit is the note:
 * notes are selected from the deck's cards, and every card of a selected note
 * is included with its own deck. Stops before reading data when a required
 * action is unsupported, and lists every missing media file.
 *
 * The reads are separate requests, so edits made in Anki meanwhile can make
 * them disagree; the archive states `consistentSnapshot: false`.
 */
export async function collectExchangeArchiveInput(
  client: ExchangeArchiveSource,
  options: CollectExchangeArchiveOptions
): Promise<ExchangeArchiveInput> {
  const ankiConnectVersion = await client.version();
  const supported = new Set(
    await client.supportedActions([...EXCHANGE_EXPORT_ACTIONS])
  );
  const unsupported = EXCHANGE_EXPORT_ACTIONS.filter(a => !supported.has(a));
  if (unsupported.length > 0) {
    throw new ExchangeArchiveError(
      'This AnkiConnect cannot export an exchange archive. Update the AnkiConnect add-on. Unsupported actions:',
      unsupported
    );
  }

  const deckQuery = `deck:"${options.deck.replace(/"/g, '\\"')}"`;
  const search = options.query ? `${deckQuery} ${options.query}` : deckQuery;
  const deckCards = await client.cardsInfo(await client.findCards(search));
  if (deckCards.length === 0) {
    throw new ExchangeArchiveError(`No cards match ${search}`);
  }

  const noteIds = [...new Set(deckCards.map(card => card.note))].sort(
    (a, b) => a - b
  );
  const notes = await client.notesInfo(noteIds);
  const returned = new Set(notes.map(note => note.noteId));
  const vanished = noteIds.filter(id => !returned.has(id));
  if (vanished.length > 0) {
    throw new ExchangeArchiveError(
      'Notes disappeared during export; try again when Anki is idle:',
      vanished.map(String)
    );
  }

  const cardsById = new Map(deckCards.map(card => [card.cardId, card]));
  const otherCardIds = notes
    .flatMap(note => note.cards)
    .filter(id => !cardsById.has(id));
  if (otherCardIds.length > 0) {
    (await client.cardsInfo(otherCardIds)).forEach(card =>
      cardsById.set(card.cardId, card)
    );
  }

  const modelNames = [...new Set(notes.map(note => note.modelName))].sort();
  const models = (await client.findModelsByName(modelNames)).map(
    toExchangeModel
  );
  const exchangeNotes = notes.map(toExchangeNote);

  const missingMedia: string[] = [];
  const media: ExchangeArchiveInput['media'] = [];
  for (const name of collectArchiveMediaReferences(models, exchangeNotes)) {
    const contents = await client.retrieveMediaFile(name);
    if (contents === false) {
      missingMedia.push(name);
    } else {
      media.push({ name, bytes: decodeBase64(contents) });
    }
  }
  if (missingMedia.length > 0) {
    throw new ExchangeArchiveError(
      'Referenced media files are missing from the Anki collection (Tools > Check Media):',
      missingMedia
    );
  }

  return {
    createdAt: options.createdAt,
    generator: options.generator,
    source: {
      kind: 'ankiconnect',
      ankiConnectVersion,
      decks: [options.deck],
      ...(options.query ? { query: options.query } : {}),
    },
    models,
    notes: exchangeNotes,
    cards: [...cardsById.values()].map(toExchangeCard),
    media,
  };
}
