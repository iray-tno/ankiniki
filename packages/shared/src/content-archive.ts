import type { AnkiConnectClient } from './anki-client';
import type {
  ExchangeArchive,
  ExchangeArchiveInput,
  Sha256,
} from './anki-exchange-archive';
import { toExchangeModel } from './anki-exchange-collect';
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

/**
 * Puts the notes of a lesson's archive in the order of the lesson. The archive
 * has them by ID, and Anki shows new cards in the order they were added.
 */
export function inLessonOrder(
  archive: ExchangeArchive,
  content: AnyContentPackage
): ExchangeArchive {
  const position = new Map(
    contentNotes(content).map((note, index) => [note.key, index])
  );
  const of = (note: ExchangeArchive['notes'][number]) =>
    position.get(note.fields.ContentId) ?? position.size;
  return {
    ...archive,
    notes: [...archive.notes].sort((a, b) => of(a) - of(b)),
  };
}

/**
 * Lets note types stay as the user has styled them in Anki: a lesson only needs
 * their fields. Without this, another font would block the whole lesson.
 */
export async function keepNoteTypeLooks(
  archive: ExchangeArchive,
  target: Pick<AnkiConnectClient, 'modelNames' | 'findModelsByName'>
): Promise<ExchangeArchive> {
  const inAnki = new Set(await target.modelNames());
  const names = archive.models.map(model => model.name);
  const existing = new Map(
    (await target.findModelsByName(names.filter(name => inAnki.has(name))))
      .map(toExchangeModel)
      .map(model => [model.name, model])
  );
  const sameFields = (a: string[], b: string[]) =>
    a.length === b.length && a.every((name, i) => name === b[i]);
  return {
    ...archive,
    models: archive.models.map(model => {
      const styled = existing.get(model.name);
      return styled &&
        styled.kind === model.kind &&
        sameFields(styled.fields, model.fields)
        ? styled
        : model;
    }),
  };
}

/**
 * Practices of the lesson that Anki still has and the lesson does not: removed
 * ones, and the old side of renamed ones. Sending a lesson never deletes them.
 */
export async function practicesOnlyInAnki(
  content: AnyContentPackage,
  target: Pick<AnkiConnectClient, 'findNotes' | 'notesInfo'>
): Promise<string[]> {
  const prefix = `${content.packageId}/`;
  // An underscore stands for any character in a search.
  const ids = await target.findNotes(
    `"ContentId:${prefix.replace(/_/g, '\\_')}*"`
  );
  if (ids.length === 0) {
    return [];
  }
  const current = new Set(contentNotes(content).map(note => note.key));
  return (await target.notesInfo(ids))
    .map(note => note.fields?.ContentId?.value ?? '')
    .filter(key => key.startsWith(prefix) && !current.has(key))
    .sort();
}
