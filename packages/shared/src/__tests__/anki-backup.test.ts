import { describe, expect, it, vi } from 'vitest';
import {
  cardsMissingFromPackage,
  deckFileName,
  decksOfNotes,
} from '../anki-backup';
import type { CardInfo } from '../anki-client';

function anki(decks: Record<number, string>) {
  return {
    findCards: vi.fn(async (_query: string) => Object.keys(decks).map(Number)),
    cardsInfo: vi.fn(async (ids: number[]) =>
      ids.map(cardId => ({ cardId, deckName: decks[cardId] }) as CardInfo)
    ),
  };
}

describe('deck backups', () => {
  it('finds the fewest decks that hold the notes', async () => {
    const target = anki({ 1: 'A::B', 2: 'A', 3: 'A::B::C', 4: 'AB', 5: 'AB' });
    expect(await decksOfNotes([7, 8], target)).toEqual(['A', 'AB']);
    expect(target.findCards).toHaveBeenCalledWith('nid:7,8');
    // "nid:" alone would be an error in Anki.
    expect(await decksOfNotes([], target)).toEqual([]);
    expect(target.findCards).toHaveBeenCalledTimes(1);
  });

  it('counts the cards a filtered deck has borrowed', async () => {
    const target = anki({ 1: 'Cram', 2: 'A', 3: 'A::Cram' });
    expect(await cardsMissingFromPackage('A', target)).toBe(1);
    expect(target.findCards).toHaveBeenCalledWith('deck:"A" (deck:filtered)');
    expect(await cardsMissingFromPackage('A', anki({}))).toBe(0);
  });

  it('keeps deck names readable as file names', () => {
    expect(deckFileName('日本語::N5 / 単語?')).toBe('日本語__N5 _ 単語_');
    expect(deckFileName(' .a. ')).toBe('a');
  });
});
