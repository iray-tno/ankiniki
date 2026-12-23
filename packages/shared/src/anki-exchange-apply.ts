import type { AnkiConnectClient } from './anki-client';
import {
  ExchangeArchiveError,
  encodeBase64Bytes,
  type ExchangeArchive,
} from './anki-exchange-archive';
import type { ExchangeImportPlan } from './anki-exchange-plan';

/** AnkiConnect actions applying an import plan uses. */
export const EXCHANGE_APPLY_ACTIONS = [
  'createModel',
  'createDeck',
  'storeMediaFile',
  'addNote',
  'notesInfo',
  'cardsInfo',
  'changeDeck',
] as const;

export type ExchangeApplyTarget = Pick<
  AnkiConnectClient,
  | 'supportedActions'
  | 'createModel'
  | 'createDeck'
  | 'storeMediaFile'
  | 'addNote'
  | 'notesInfo'
  | 'cardsInfo'
  | 'changeDeck'
>;

export type ExchangeApplyStep = 'model' | 'deck' | 'media' | 'note' | 'move';

export interface ExchangeImportResult {
  modelsCreated: string[];
  decksCreated: string[];
  mediaStored: string[];
  /** Archive note ID → note ID in the target collection. */
  notesAdded: Array<{ sourceNoteId: number; noteId: number }>;
  cardsMoved: number;
  /** Cards Anki generated differently from the archive. */
  warnings: string[];
  /**
   * Set when a write failed. Everything listed above was already written;
   * nothing is rolled back.
   */
  failure?: { step: ExchangeApplyStep; item: string; message: string };
}

export class StepFailure extends Error {
  constructor(
    readonly step: string,
    readonly item: string,
    cause: unknown
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

export async function runStep<T>(
  name: string,
  item: string,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new StepFailure(name, item, error);
  }
}

/** Undefined when Anki has exactly the archive's card ordinals. */
export function describeCardDifference(
  cards: Array<{ ord: number }>,
  archived: number[]
): string | undefined {
  const list = (ords: Iterable<number>) =>
    [...new Set(ords)].sort((a, b) => a - b).join(', ');
  const generated = list(cards.map(card => card.ord));
  const expected = list(archived);
  return generated === expected
    ? undefined
    : `Anki generated card ordinals [${generated}], archive has [${expected}]`;
}

/**
 * Writes a plan from `planExchangeArchiveImport` to Anki, in the order models,
 * decks, media, notes. Each note is added to its first card's deck with its raw
 * fields and tags, then its other cards are moved to their own decks by
 * template ordinal. Media is stored without overwriting. The first failed
 * write stops the import and is reported with what was already written.
 *
 * Plan right before applying: the plan is not re-checked against Anki here,
 * apart from Anki's own refusals (existing model names, duplicate notes).
 */
export async function applyExchangeArchiveImport(
  archive: ExchangeArchive,
  plan: ExchangeImportPlan,
  target: ExchangeApplyTarget
): Promise<ExchangeImportResult> {
  if (!plan.canApply) {
    throw new ExchangeArchiveError(
      'This import plan has conflicts or blocked notes and cannot be applied'
    );
  }
  const supported = new Set(
    await target.supportedActions([...EXCHANGE_APPLY_ACTIONS])
  );
  const unsupported = EXCHANGE_APPLY_ACTIONS.filter(a => !supported.has(a));
  if (unsupported.length > 0) {
    throw new ExchangeArchiveError(
      'This AnkiConnect cannot apply an archive import. Update the AnkiConnect add-on. Unsupported actions:',
      unsupported
    );
  }

  const result: ExchangeImportResult = {
    modelsCreated: [],
    decksCreated: [],
    mediaStored: [],
    notesAdded: [],
    cardsMoved: 0,
    warnings: [],
  };
  const models = new Map(archive.models.map(m => [m.name, m]));
  const media = new Map(archive.media.map(m => [m.name, m]));
  const notes = new Map(archive.notes.map(n => [n.noteId, n]));
  const cardOrds = new Map<number, number[]>();
  for (const card of archive.cards) {
    cardOrds.set(card.noteId, [...(cardOrds.get(card.noteId) ?? []), card.ord]);
  }

  try {
    for (const entry of plan.models.filter(m => m.action === 'create')) {
      const model = models.get(entry.name)!;
      await runStep('model', model.name, () =>
        target.createModel({
          modelName: model.name,
          inOrderFields: model.fields,
          css: model.css,
          isCloze: model.kind === 'cloze',
          cardTemplates: model.templates.map(t => ({
            Name: t.name,
            Front: t.front,
            Back: t.back,
          })),
        })
      );
      result.modelsCreated.push(model.name);
    }

    for (const deck of plan.decks.filter(d => d.action === 'create')) {
      await runStep('deck', deck.name, () => target.createDeck(deck.name));
      result.decksCreated.push(deck.name);
    }

    for (const entry of plan.media.filter(m => m.action === 'store')) {
      const file = media.get(entry.name)!;
      const stored = await runStep('media', file.name, () =>
        target.storeMediaFile(
          file.name,
          encodeBase64Bytes(archive.mediaBytes.get(file.path)!),
          false
        )
      );
      if (stored !== file.name) {
        throw new StepFailure(
          'media',
          file.name,
          `Anki stored the file as "${stored}"; a file with this name appeared after planning`
        );
      }
      result.mediaStored.push(file.name);
    }

    for (const entry of plan.notes) {
      if (entry.action !== 'create') {
        continue;
      }
      const note = notes.get(entry.noteId)!;
      const item = `note ${note.noteId}`;
      const noteId = await runStep('note', item, () =>
        target.addNote(entry.deckName, note.modelName, note.fields, note.tags)
      );
      result.notesAdded.push({ sourceNoteId: note.noteId, noteId });

      const generated = await runStep('move', item, async () => {
        const [info] = await target.notesInfo([noteId]);
        return target.cardsInfo(info?.cards ?? []);
      });
      const byOrd = new Map(generated.map(card => [card.ord, card.cardId]));
      const difference = describeCardDifference(
        generated,
        cardOrds.get(note.noteId) ?? []
      );
      if (difference) {
        result.warnings.push(`${item}: ${difference}`);
      }
      for (const move of entry.moves) {
        const cardId = byOrd.get(move.ord);
        if (cardId === undefined) {
          continue;
        }
        await runStep('move', `${item} card ${move.ord}`, () =>
          target.changeDeck([cardId], move.deckName)
        );
        result.cardsMoved++;
      }
    }
  } catch (error) {
    if (!(error instanceof StepFailure)) {
      throw error;
    }
    result.failure = {
      step: error.step as ExchangeApplyStep,
      item: error.item,
      message: error.message,
    };
  }
  return result;
}
