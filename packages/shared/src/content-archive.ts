import type { ExchangeArchiveInput, Sha256 } from './anki-exchange-archive';
import {
  contentMediaName,
  contentNotes,
  usedContentAssets,
} from './content-notes';
import type { AnyContentPackage } from './content-package';

export interface ContentArchiveOptions {
  deck: string;
  /** A later archive replaces the text of an earlier one, never the reverse. */
  createdAt: string;
  generator: ExchangeArchiveInput['generator'];
  readAsset: (asset: AnyContentPackage['assets'][number]) => Uint8Array;
  sha256: Sha256;
}

/**
 * A lesson as an exchange archive, for everything that can import one. The IDs
 * depend only on the identity of each practice, so that a lesson that changed or
 * grew is recognized and progress stays with its cards.
 */
export function contentArchiveInput(
  content: AnyContentPackage,
  { deck, createdAt, generator, readAsset, sha256 }: ContentArchiveOptions
): ExchangeArchiveInput {
  const encoder = new TextEncoder();
  // 48 bits: exact as a JSON number, and too many to meet by chance.
  const id = (text: string) =>
    Number.parseInt(sha256(encoder.encode(text)).slice(0, 12), 16);
  const notes = contentNotes(content).map(note => ({
    ...note,
    noteId: id(`ankiniki-content-note\0${note.key}`),
    cardId: id(`ankiniki-content-card\0${note.key}`),
  }));
  return {
    createdAt,
    generator,
    source: {
      kind: 'lesson',
      packageId: content.packageId,
      revision: content.revision,
      decks: [deck],
    },
    models: [...new Map(notes.map(n => [n.model.name, n.model])).values()],
    notes: notes.map(({ noteId, model, fields }) => ({
      noteId,
      modelName: model.name,
      tags: ['ankiniki::content'],
      fields,
    })),
    cards: notes.map(({ noteId, cardId }) => ({
      cardId,
      noteId,
      ord: 0,
      deckName: deck,
    })),
    media: usedContentAssets(content).map(asset => ({
      name: contentMediaName(asset),
      bytes: readAsset(asset),
    })),
  };
}
