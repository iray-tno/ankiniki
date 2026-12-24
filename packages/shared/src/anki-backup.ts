import type { AnkiConnectClient } from './anki-client';
import { deckSearch } from './utils';

/**
 * Backups are Anki's own deck packages: AnkiConnect writes them, with
 * scheduling, review history and media.
 */
export type BackupTarget = Pick<
  AnkiConnectClient,
  'findCards' | 'cardsInfo' | 'exportPackage'
>;

/** The fewest decks whose packages contain every card of the notes. */
export async function decksOfNotes(
  noteIds: number[],
  anki: Pick<BackupTarget, 'findCards' | 'cardsInfo'>
): Promise<string[]> {
  if (noteIds.length === 0) {
    return [];
  }
  const cards = await anki.cardsInfo(
    await anki.findCards(`nid:${noteIds.join(',')}`)
  );
  const decks = [...new Set(cards.map(card => card.deckName))].sort();
  // A package includes the subdecks.
  return decks.filter(
    deck => !decks.some(other => deck.startsWith(`${other}::`))
  );
}

/**
 * How many cards of a deck its package leaves out: those a filtered deck has
 * borrowed at the moment, unless that is part of the deck as well.
 */
export async function cardsMissingFromPackage(
  deck: string,
  anki: Pick<BackupTarget, 'findCards' | 'cardsInfo'>
): Promise<number> {
  const borrowed = await anki.findCards(deckSearch(deck, 'deck:filtered'));
  if (borrowed.length === 0) {
    return 0;
  }
  const cards = await anki.cardsInfo(borrowed);
  return cards.filter(
    card => card.deckName !== deck && !card.deckName.startsWith(`${deck}::`)
  ).length;
}

/** A deck name as a file name, without what Windows refuses. */
export function deckFileName(deck: string): string {
  return deck
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, '_')
    .replace(/^[ .]+|[ .]+$/g, '');
}
