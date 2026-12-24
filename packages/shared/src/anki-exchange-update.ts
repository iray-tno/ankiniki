import type { AnkiConnectClient, NoteInfo } from './anki-client';
import {
  EXCHANGE_APPLY_ACTIONS,
  StepFailure,
  applyExchangeArchiveImport,
  describeCardDifference,
  runStep,
  type ExchangeApplyStep,
  type ExchangeApplyTarget,
  type ExchangeImportResult,
} from './anki-exchange-apply';
import {
  ExchangeArchiveError,
  type ExchangeArchive,
  type ExchangeNote,
  type Sha256,
} from './anki-exchange-archive';
import {
  completeImportPlan,
  planExchangeArchiveImport,
  type ExchangeImportPlan,
  type ExchangeImportTarget,
  type NotePlan,
} from './anki-exchange-plan';

/** Actions planning an update reads, besides those of an import plan. */
const UPDATE_PLAN_ACTIONS = ['findNotes', 'notesInfo'] as const;

/** AnkiConnect actions applying an update plan uses. */
export const EXCHANGE_UPDATE_ACTIONS = [
  ...EXCHANGE_APPLY_ACTIONS,
  'updateNoteFields',
  'addTags',
] as const;

export type ExchangeUpdatePlanTarget = ExchangeImportTarget &
  Pick<AnkiConnectClient, (typeof UPDATE_PLAN_ACTIONS)[number]>;

export type ExchangeUpdateTarget = ExchangeApplyTarget &
  Pick<AnkiConnectClient, 'updateNoteFields' | 'addTags'>;

export interface NoteUpdate {
  /** Note ID in the archive. */
  noteId: number;
  /** The note in Anki that is changed. */
  targetNoteId: number;
  /** Why the two count as the same note. */
  matchedBy: 'id' | 'first-field';
  fields: Array<{ name: string; before: string; after: string }>;
  /** Tags of the archive the note does not have. No tag is removed. */
  tagsToAdd: string[];
}

export type UpdateBlockReason =
  | Extract<NotePlan, { action: 'blocked' }>['reason']
  /** More than one note could be the same note. */
  | 'ambiguous'
  /** The note was edited in Anki after the archive was created. */
  | 'newer-in-anki'
  /** When the note was edited, or the archive created, is not known. */
  | 'age-unknown';

export interface ExchangeUpdatePlan {
  /** Note types, media, decks and notes to create, as in a plain import. */
  create: ExchangeImportPlan;
  updates: NoteUpdate[];
  /** Archive IDs of notes that already have this content. */
  unchanged: number[];
  blocked: Array<{ noteId: number; reason: UpdateBlockReason }>;
  canApply: boolean;
}

export interface ExchangeUpdateOptions {
  /** Also overwrite notes edited in Anki after the archive was created. */
  overwriteNewer?: boolean;
}

/** `failure` may also name an update; everything listed was already written. */
export type ExchangeUpdateResult = Omit<ExchangeImportResult, 'failure'> & {
  notesUpdated: Array<{ sourceNoteId: number; noteId: number }>;
  failure?: {
    step: ExchangeApplyStep | 'update';
    item: string;
    message: string;
  };
};

const NOTES_PER_REQUEST = 500;

/** Anki stores note text in NFC, so other forms are not a difference. */
const same = (a: string | undefined, b: string) =>
  a !== undefined && a.normalize('NFC') === b.normalize('NFC');

async function requireActions(
  target: Pick<AnkiConnectClient, 'supportedActions'>,
  purpose: string,
  actions: readonly string[]
): Promise<void> {
  const supported = new Set(await target.supportedActions([...actions]));
  const unsupported = actions.filter(action => !supported.has(action));
  if (unsupported.length > 0) {
    throw new ExchangeArchiveError(
      `This AnkiConnect cannot ${purpose}. Update the AnkiConnect add-on. Unsupported actions:`,
      unsupported
    );
  }
}

/** Every note of a note type. The search is escaped and checked again. */
async function notesOfModel(
  target: Pick<AnkiConnectClient, 'findNotes' | 'notesInfo'>,
  modelName: string
): Promise<NoteInfo[]> {
  const escaped = modelName.replace(/[\\"*_:]/g, '\\$&');
  const ids = await target.findNotes(`"note:${escaped}"`);
  const notes: NoteInfo[] = [];
  for (let i = 0; i < ids.length; i += NOTES_PER_REQUEST) {
    notes.push(
      ...(await target.notesInfo(ids.slice(i, i + NOTES_PER_REQUEST)))
    );
  }
  return notes.filter(note => note.modelName === modelName);
}

/**
 * Works out what bringing this Anki up to date with a verified archive would
 * do, reading only. Never guesses: a note that could be more than one note is
 * blocked.
 *
 * An archive note is the same note as one in Anki with an identical note type
 * and either the same note ID or, without that, the same first field. Updating
 * replaces the fields that differ and adds missing tags. Everything else about
 * the note stays: other tags, the decks of its cards and their scheduling.
 * Notes without a counterpart are created as in `planExchangeArchiveImport`.
 */
export async function planExchangeArchiveUpdate(
  archive: ExchangeArchive,
  target: ExchangeUpdatePlanTarget,
  sha256: Sha256,
  { overwriteNewer = false }: ExchangeUpdateOptions = {}
): Promise<ExchangeUpdatePlan> {
  await requireActions(target, 'plan an archive update', UPDATE_PLAN_ACTIONS);
  const base = await planExchangeArchiveImport(archive, target, sha256);

  const existing = new Map<string, NoteInfo[]>();
  for (const model of base.models.filter(m => m.action === 'match')) {
    existing.set(model.name, await notesOfModel(target, model.name));
  }
  const firstFields = new Map(archive.models.map(m => [m.name, m.fields[0]]));

  const findCounterparts = (note: ExchangeNote) => {
    const candidates = existing.get(note.modelName) ?? [];
    const firstField = firstFields.get(note.modelName)!;
    const wanted = note.fields[firstField];
    const byId = candidates.filter(c => c.noteId === note.noteId);
    const byFirstField =
      wanted === ''
        ? []
        : candidates.filter(c => same(c.fields[firstField]?.value, wanted));
    return {
      matchedBy: byId.length > 0 ? ('id' as const) : ('first-field' as const),
      notes: [...new Set([...byId, ...byFirstField])],
    };
  };
  const counterparts = new Map(
    archive.notes.map(note => [note.noteId, findCounterparts(note)])
  );
  const claims = new Map<number, number>();
  for (const { notes } of counterparts.values()) {
    for (const { noteId } of notes) {
      claims.set(noteId, (claims.get(noteId) ?? 0) + 1);
    }
  }

  const createdAt = Date.parse(archive.manifest.createdAt);
  const baseNotes = new Map(base.notes.map(note => [note.noteId, note]));
  const creates: NotePlan[] = [];
  const updates: NoteUpdate[] = [];
  const unchanged: number[] = [];
  const blocked: ExchangeUpdatePlan['blocked'] = [];
  for (const note of archive.notes) {
    const { noteId } = note;
    const { matchedBy, notes } = counterparts.get(noteId)!;
    if (notes.length === 0) {
      const plan = baseNotes.get(noteId)!;
      if (plan.action === 'create') {
        creates.push(plan);
      } else {
        blocked.push({ noteId, reason: plan.reason });
      }
      continue;
    }
    if (notes.length > 1 || claims.get(notes[0].noteId)! > 1) {
      blocked.push({ noteId, reason: 'ambiguous' });
      continue;
    }
    const [current] = notes;
    const fields = Object.entries(note.fields)
      .filter(([name, after]) => !same(current.fields[name]?.value, after))
      .map(([name, after]) => ({
        name,
        before: current.fields[name]?.value ?? '',
        after,
      }));
    // Anki ignores case when comparing tags.
    const tags = new Set(current.tags.map(tag => tag.toLowerCase()));
    const tagsToAdd = note.tags.filter(tag => !tags.has(tag.toLowerCase()));
    // The format accepts dates that do not exist, such as month 13.
    const ageUnknown = current.mod === undefined || Number.isNaN(createdAt);
    if (fields.length === 0 && tagsToAdd.length === 0) {
      unchanged.push(noteId);
    } else if (note.fields[firstFields.get(note.modelName)!] === '') {
      blocked.push({ noteId, reason: 'duplicate-or-empty' });
    } else if (
      fields.length > 0 &&
      !overwriteNewer &&
      (ageUnknown || current.mod! * 1000 > createdAt)
    ) {
      blocked.push({
        noteId,
        reason: ageUnknown ? 'age-unknown' : 'newer-in-anki',
      });
    } else {
      updates.push({
        noteId,
        targetNoteId: current.noteId,
        matchedBy,
        fields,
        tagsToAdd,
      });
    }
  }

  // Cards of existing notes stay where they are, so their decks are not needed.
  const usedDecks = new Set(
    creates.flatMap(note =>
      note.action === 'create'
        ? [note.deckName, ...note.moves.map(move => move.deckName)]
        : []
    )
  );
  const create = completeImportPlan({
    models: base.models,
    media: base.media,
    decks: base.decks.filter(deck => usedDecks.has(deck.name)),
    notes: creates,
  });
  return {
    create,
    updates,
    unchanged,
    blocked,
    canApply: create.canApply && blocked.length === 0,
  };
}

/**
 * Writes a plan from `planExchangeArchiveUpdate` to Anki: first everything to
 * create, then the updates. Right before each update the note is read again,
 * and the update is refused if a field to replace changed since planning. The
 * first failed write stops, and nothing is rolled back.
 */
export async function applyExchangeArchiveUpdate(
  archive: ExchangeArchive,
  plan: ExchangeUpdatePlan,
  target: ExchangeUpdateTarget
): Promise<ExchangeUpdateResult> {
  if (!plan.canApply) {
    throw new ExchangeArchiveError(
      'This update plan has conflicts or blocked notes and cannot be applied'
    );
  }
  await requireActions(
    target,
    'apply an archive update',
    EXCHANGE_UPDATE_ACTIONS
  );
  const result: ExchangeUpdateResult = {
    ...(await applyExchangeArchiveImport(archive, plan.create, target)),
    notesUpdated: [],
  };
  if (result.failure) {
    return result;
  }

  try {
    for (const update of plan.updates) {
      const item = `note ${update.noteId}`;
      const warning = await runStep('update', item, () =>
        updateNote(archive, update, target)
      );
      result.notesUpdated.push({
        sourceNoteId: update.noteId,
        noteId: update.targetNoteId,
      });
      if (warning) {
        result.warnings.push(`${item}: ${warning}`);
      }
    }
  } catch (error) {
    if (!(error instanceof StepFailure)) {
      throw error;
    }
    result.failure = {
      step: error.step as ExchangeApplyStep | 'update',
      item: error.item,
      message: error.message,
    };
  }
  return result;
}

/** Returns a warning when the note's cards do not match the archive. */
async function updateNote(
  archive: ExchangeArchive,
  { noteId, targetNoteId, fields, tagsToAdd }: NoteUpdate,
  target: ExchangeUpdateTarget
): Promise<string | undefined> {
  const [current] = await target.notesInfo([targetNoteId]);
  const changed = fields.filter(
    field => current?.fields?.[field.name]?.value !== field.before
  );
  if (!current?.fields || changed.length > 0) {
    throw new Error(
      current?.fields
        ? `changed in Anki after planning (${changed.map(f => f.name).join(', ')}); nothing was written to it`
        : 'no longer exists in Anki'
    );
  }
  if (fields.length > 0) {
    await target.updateNoteFields(
      targetNoteId,
      Object.fromEntries(fields.map(field => [field.name, field.after]))
    );
  }
  if (tagsToAdd.length > 0) {
    await target.addTags([targetNoteId], tagsToAdd.join(' '));
  }
  if (fields.length === 0) {
    return undefined;
  }

  // AnkiConnect reports success even when an open editor keeps the old text.
  const [written] = await target.notesInfo([targetNoteId]);
  const kept = fields.filter(
    field => !same(written?.fields?.[field.name]?.value, field.after)
  );
  if (kept.length > 0) {
    throw new Error(
      `Anki did not store the new text of ${kept.map(f => f.name).join(', ')}. Close the note in Anki's browser and editor, then try again`
    );
  }
  return describeCardDifference(
    await target.cardsInfo(written.cards),
    archive.cards.filter(card => card.noteId === noteId).map(card => card.ord)
  );
}
