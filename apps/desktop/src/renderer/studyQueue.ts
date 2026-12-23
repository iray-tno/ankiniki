import type { AnkiCardInfo } from './types';

/** How long before its time a learning card may be shown; Anki's default. */
const LEARN_AHEAD_MS = 20 * 60 * 1000;

export interface QueuedCard {
  card: AnkiCardInfo;
  /** When a card in learning is due again, in ms; absent for other cards. */
  dueAt?: number;
}

/**
 * The card to show next: learning cards that are due, then the others, then
 * learning cards due soon. Undefined when only later cards, or none, are left.
 */
export function nextCard(
  queue: QueuedCard[],
  now: number
): QueuedCard | undefined {
  const learning = queue
    .filter(entry => entry.dueAt !== undefined)
    .sort((a, b) => a.dueAt! - b.dueAt!)[0];
  if (learning && learning.dueAt! <= now) {
    return learning;
  }
  const other = queue.find(entry => entry.dueAt === undefined);
  if (other) {
    return other;
  }
  return learning && learning.dueAt! <= now + LEARN_AHEAD_MS
    ? learning
    : undefined;
}
