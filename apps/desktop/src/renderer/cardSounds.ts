import type { CardContent, CardSounds, SoundSource } from './types';

export type CardSide = 'question' | 'answer';

export interface CardSound {
  /** Anki's mark for it in the card's HTML. */
  mark: string;
  source: SoundSource;
  /** Whether it belongs to this side, not to the front repeated on the back. */
  own: boolean;
}

const MARK = /\[anki:play:([qa]):(\d+)\]/g;

/** The audio of one side of a card, in the order Anki plays it. */
export function soundsOn(
  card: CardContent,
  side: CardSide,
  files?: Pick<CardSounds, CardSide>
): CardSound[] {
  const sounds = new Map<string, CardSound>();
  for (const [mark, origin, number] of card[side].matchAll(MARK)) {
    const from = origin === 'q' ? 'question' : 'answer';
    const source = files?.[from][Number(number)] ?? null;
    sounds.set(mark, { mark, source, own: from === side });
  }
  return [...sounds.values()];
}

/** What stands for each sound, in the card and on its button. */
export function soundLabel(index: number, count: number): string {
  return count > 1 ? `🔊${index + 1}` : '🔊';
}
