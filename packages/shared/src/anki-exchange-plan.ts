import type { AnkiConnectClient, AnkiModelDefinition } from './anki-client';
import {
  ExchangeArchiveError,
  decodeBase64Bytes,
  type ExchangeArchive,
  type ExchangeModel,
  type Sha256,
} from './anki-exchange-archive';

/** AnkiConnect actions an import plan reads. Planning never writes. */
export const EXCHANGE_PLAN_ACTIONS = [
  'deckNames',
  'deckNamesAndIds',
  'modelNames',
  'findModelsByName',
  'retrieveMediaFile',
  'canAddNotes',
] as const;

export type ExchangeImportTarget = Pick<
  AnkiConnectClient,
  | 'supportedActions'
  | 'getDeckNames'
  | 'defaultDeckName'
  | 'modelNames'
  | 'findModelsByName'
  | 'retrieveMediaFile'
  | 'canAddNotes'
>;

export type ModelPlan =
  | { name: string; action: 'create' }
  | { name: string; action: 'match' }
  | { name: string; action: 'conflict'; differences: string[] };

export type MediaPlan =
  | { name: string; action: 'store' }
  | { name: string; action: 'skip-identical' }
  | { name: string; action: 'conflict' };

export type NotePlan =
  | {
      noteId: number;
      action: 'create';
      /** Deck the note is added to (its first card's deck). */
      deckName: string;
      /** Cards to move afterwards: card ordinal → deck. */
      moves: Array<{ ord: number; deckName: string }>;
    }
  | {
      noteId: number;
      action: 'blocked';
      reason: 'model-conflict' | 'duplicate-or-empty';
    };

export interface ExchangeImportPlan {
  models: ModelPlan[];
  media: MediaPlan[];
  decks: Array<{ name: string; action: 'create' | 'exists' }>;
  notes: NotePlan[];
  summary: {
    modelsToCreate: number;
    modelConflicts: number;
    mediaToStore: number;
    mediaIdentical: number;
    mediaConflicts: number;
    decksToCreate: number;
    notesToCreate: number;
    cardMoves: number;
    notesBlocked: number;
  };
  /** True when applying the plan would not stop on a conflict or blocked note. */
  canApply: boolean;
}

function describeModelDifferences(
  wanted: ExchangeModel,
  existing: AnkiModelDefinition
): string[] {
  const differences: string[] = [];
  const kind = existing.type === 1 ? 'cloze' : 'standard';
  if (kind !== wanted.kind) {
    differences.push(`type is ${kind}, archive has ${wanted.kind}`);
  }
  const fields = [...existing.flds]
    .sort((a, b) => a.ord - b.ord)
    .map(f => f.name);
  if (fields.join('\u0000') !== wanted.fields.join('\u0000')) {
    differences.push(
      `fields are [${fields.join(', ')}], archive has [${wanted.fields.join(', ')}]`
    );
  }
  const templates = [...existing.tmpls].sort((a, b) => a.ord - b.ord);
  if (
    templates.map(t => t.name).join('\u0000') !==
    wanted.templates.map(t => t.name).join('\u0000')
  ) {
    differences.push(
      `templates are [${templates.map(t => t.name).join(', ')}], archive has [${wanted.templates.map(t => t.name).join(', ')}]`
    );
  } else {
    templates.forEach((template, i) => {
      if (template.qfmt !== wanted.templates[i].front) {
        differences.push(`template "${template.name}" front differs`);
      }
      if (template.afmt !== wanted.templates[i].back) {
        differences.push(`template "${template.name}" back differs`);
      }
    });
  }
  if (existing.css !== wanted.css) {
    differences.push('CSS differs');
  }
  return differences;
}

/**
 * Works out what importing a verified archive into this Anki would do, reading
 * only. Models are matched by name and must be identical (kind, field order,
 * templates, CSS); media is matched by name and compared by SHA-256. Notes are
 * always created as new notes, as in the note-content JSON contract.
 */
export async function planExchangeArchiveImport(
  archive: ExchangeArchive,
  target: ExchangeImportTarget,
  sha256: Sha256
): Promise<ExchangeImportPlan> {
  const supported = new Set(
    await target.supportedActions([...EXCHANGE_PLAN_ACTIONS])
  );
  const unsupported = EXCHANGE_PLAN_ACTIONS.filter(a => !supported.has(a));
  if (unsupported.length > 0) {
    throw new ExchangeArchiveError(
      'This AnkiConnect cannot plan an archive import. Update the AnkiConnect add-on. Unsupported actions:',
      unsupported
    );
  }

  const existingNames = new Set(await target.modelNames());
  const existingModels = new Map(
    (
      await target.findModelsByName(
        archive.models.map(m => m.name).filter(n => existingNames.has(n))
      )
    ).map(model => [model.name, model])
  );
  const models: ModelPlan[] = archive.models.map(model => {
    const existing = existingModels.get(model.name);
    if (!existing) {
      return { name: model.name, action: 'create' };
    }
    const differences = describeModelDifferences(model, existing);
    return differences.length > 0
      ? { name: model.name, action: 'conflict', differences }
      : { name: model.name, action: 'match' };
  });
  const modelActions = new Map(models.map(m => [m.name, m.action]));

  const media: MediaPlan[] = [];
  for (const entry of archive.media) {
    const existing = await target.retrieveMediaFile(entry.name);
    if (existing === false) {
      media.push({ name: entry.name, action: 'store' });
    } else if (sha256(decodeBase64Bytes(existing)) === entry.sha256) {
      media.push({ name: entry.name, action: 'skip-identical' });
    } else {
      media.push({ name: entry.name, action: 'conflict' });
    }
  }

  const existingDecks = new Set(await target.getDeckNames());
  const decks = [...new Set(archive.cards.map(card => card.deckName))]
    .sort()
    .map(name => ({
      name,
      action: existingDecks.has(name)
        ? ('exists' as const)
        : ('create' as const),
    }));

  // Duplicate checks are only meaningful for models that already exist.
  const checkable = archive.notes.filter(
    note => modelActions.get(note.modelName) === 'match'
  );
  const cardsByNote = new Map<number, typeof archive.cards>();
  for (const card of [...archive.cards].sort((a, b) => a.ord - b.ord)) {
    cardsByNote.set(card.noteId, [
      ...(cardsByNote.get(card.noteId) ?? []),
      card,
    ]);
  }
  // AnkiConnect also answers "no" for a deck that does not exist yet. It looks
  // for duplicates in the whole collection, so another deck gives the answer.
  const firstDeck = (noteId: number) => cardsByNote.get(noteId)![0].deckName;
  const substitute = checkable.some(
    n => !existingDecks.has(firstDeck(n.noteId))
  )
    ? await target.defaultDeckName()
    : '';
  const addable =
    checkable.length > 0
      ? await target.canAddNotes(
          checkable.map(note => ({
            deckName: existingDecks.has(firstDeck(note.noteId))
              ? firstDeck(note.noteId)
              : substitute,
            modelName: note.modelName,
            fields: note.fields,
            tags: note.tags,
          }))
        )
      : [];
  const blockedAsDuplicate = new Set(
    checkable.filter((_, i) => addable[i] === false).map(note => note.noteId)
  );

  const notes: NotePlan[] = archive.notes.map(note => {
    if (modelActions.get(note.modelName) === 'conflict') {
      return {
        noteId: note.noteId,
        action: 'blocked',
        reason: 'model-conflict',
      };
    }
    if (blockedAsDuplicate.has(note.noteId)) {
      return {
        noteId: note.noteId,
        action: 'blocked',
        reason: 'duplicate-or-empty',
      };
    }
    const [first, ...rest] = cardsByNote.get(note.noteId)!;
    return {
      noteId: note.noteId,
      action: 'create',
      deckName: first.deckName,
      moves: rest
        .filter(card => card.deckName !== first.deckName)
        .map(card => ({ ord: card.ord, deckName: card.deckName })),
    };
  });

  return completeImportPlan({ models, media, decks, notes });
}

/** Adds the summary and whether the plan can be applied. */
export function completeImportPlan({
  models,
  media,
  decks,
  notes,
}: Pick<
  ExchangeImportPlan,
  'models' | 'media' | 'decks' | 'notes'
>): ExchangeImportPlan {
  const count = <T>(items: T[], test: (item: T) => boolean) =>
    items.filter(test).length;
  const summary = {
    modelsToCreate: count(models, m => m.action === 'create'),
    modelConflicts: count(models, m => m.action === 'conflict'),
    mediaToStore: count(media, m => m.action === 'store'),
    mediaIdentical: count(media, m => m.action === 'skip-identical'),
    mediaConflicts: count(media, m => m.action === 'conflict'),
    decksToCreate: count(decks, d => d.action === 'create'),
    notesToCreate: count(notes, n => n.action === 'create'),
    cardMoves: notes.reduce(
      (total, n) => total + (n.action === 'create' ? n.moves.length : 0),
      0
    ),
    notesBlocked: count(notes, n => n.action === 'blocked'),
  };
  return {
    models,
    media,
    decks,
    notes,
    summary,
    canApply:
      summary.modelConflicts === 0 &&
      summary.mediaConflicts === 0 &&
      summary.notesBlocked === 0,
  };
}
