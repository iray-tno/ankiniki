import type { AnkiConnectClient, NoteInfo } from './anki-client';
import { AnkiNoteRecordSchema, type AnkiNoteRecord } from './anki-exchange';
import type { RecordableUpdate } from './anki-update-undo';
import { ValidationError } from './types';
import { deckSearch } from './utils';

/** Actions planning reads, which old AnkiConnect versions may lack. */
const PLAN_ACTIONS = ['findNotes', 'notesInfo', 'canAddNotes'] as const;
const APPLY_ACTIONS = ['notesInfo', 'updateNote', 'addNote'] as const;

export type NoteUpdatePlanTarget = Pick<
  AnkiConnectClient,
  | 'supportedActions'
  | 'getDeckNames'
  | 'defaultDeckName'
  | 'modelNames'
  | 'modelFieldNames'
  | (typeof PLAN_ACTIONS)[number]
>;

export type NoteUpdateTarget = Pick<
  AnkiConnectClient,
  | 'supportedActions'
  | 'getDeckNames'
  | 'createDeck'
  | (typeof APPLY_ACTIONS)[number]
>;

/** An entry of the file. `entry` counts from 1. */
export interface NoteEntry {
  entry: number;
  record: AnkiNoteRecord;
  /** An entry without `tags` says nothing about them. */
  hasTags: boolean;
}

export type EntryUpdate = Required<RecordableUpdate> & { entry: number };

export type EntryBlockReason =
  /** The file names this note more than once. */
  | 'repeated-id'
  /** No note has this ID. It is not created: it may have been deleted. */
  | 'missing'
  | 'other-model'
  | 'unknown-field'
  | 'empty-first-field'
  /** A new entry whose note type is not in Anki. */
  | 'no-model'
  /** A new entry that does not have exactly the fields of its note type. */
  | 'field-mismatch'
  /** A new entry with the same first field as another one in the file. */
  | 'repeated-entry'
  /** Anki refuses the new entry: its first field is empty or already in use. */
  | 'duplicate-or-empty';

export interface NoteEntryPlan {
  updates: EntryUpdate[];
  /** Entries without a note ID. */
  creates: NoteEntry[];
  decksToCreate: string[];
  /** IDs of notes that already are as in the file. */
  unchanged: number[];
  blocked: Array<{
    entry: number;
    noteId?: number;
    reason: EntryBlockReason;
    detail?: string;
  }>;
  /** Notes in the decks the file names that are not in the file. Left alone. */
  notInFile: number[];
  canApply: boolean;
}

/** `failure` stops the rest; everything listed was already written. */
export interface NoteEntryResult {
  updated: number[];
  created: Array<{ entry: number; noteId: number }>;
  failure?: { item: string; message: string };
}

const NOTES_PER_REQUEST = 500;

/** Anki stores note text in NFC, so other forms are not a difference. */
const same = (a: string | undefined, b: string) =>
  a !== undefined && a.normalize('NFC') === b.normalize('NFC');

const hasOwn = (value: object, name: string) =>
  Object.prototype.hasOwnProperty.call(value, name);

/** Tags of `tags` that `others` lacks. Anki ignores case when comparing tags. */
function tagsMissingFrom(others: string[], tags: string[]): string[] {
  const key = (tag: string) => tag.normalize('NFC').toLowerCase();
  const known = new Set(others.map(key));
  return tags.filter(tag => {
    const isNew = !known.has(key(tag));
    known.add(key(tag));
    return isNew;
  });
}

async function requireActions(
  target: Pick<AnkiConnectClient, 'supportedActions'>,
  actions: readonly string[]
): Promise<void> {
  const supported = await target.supportedActions([...actions]);
  const missing = actions.filter(action => !supported.includes(action));
  if (missing.length > 0) {
    throw new Error(
      `This AnkiConnect cannot update notes. Update the AnkiConnect add-on. Unsupported actions: ${missing.join(', ')}`
    );
  }
}

/** Reads the array `export --format json` writes, after someone edited it. */
export function parseNoteEntries(data: unknown): NoteEntry[] {
  if (!Array.isArray(data)) {
    throw new ValidationError(
      'Expected an array of notes, as `export --format json` writes it.'
    );
  }
  return data.map((value: unknown, index) => {
    const parsed = AnkiNoteRecordSchema.safeParse(value);
    if (!parsed.success) {
      const problems = parsed.error.issues.map(
        issue => `${issue.path.join('.') || 'entry'}: ${issue.message}`
      );
      throw new ValidationError(`Entry ${index + 1}: ${problems.join('; ')}`);
    }
    // Anki splits tags at white space, so such a tag would never match.
    const spaced = parsed.data.tags.find(tag => !/^\S+$/.test(tag));
    if (spaced !== undefined) {
      throw new ValidationError(
        `Entry ${index + 1}: "${spaced}" is not one tag. Tags cannot be empty or contain spaces.`
      );
    }
    return {
      entry: index + 1,
      record: parsed.data,
      hasTags: hasOwn(value as object, 'tags'),
    };
  });
}

async function readNotes(
  target: Pick<AnkiConnectClient, 'notesInfo'>,
  ids: number[]
): Promise<Map<number, NoteInfo>> {
  const notes = new Map<number, NoteInfo>();
  for (let i = 0; i < ids.length; i += NOTES_PER_REQUEST) {
    const found = await target.notesInfo(ids.slice(i, i + NOTES_PER_REQUEST));
    for (const note of found) {
      if (note?.fields) {
        notes.set(note.noteId, note);
      }
    }
  }
  return notes;
}

/**
 * Works out what bringing Anki in line with edited note records would do,
 * reading only. A record with a note ID changes that note: the fields it names
 * and, if it has `tags`, exactly those tags. One without is a new note. The
 * decks of existing cards are not compared, since an export writes the deck it
 * was asked for, not the subdeck a card is in.
 *
 * The records do not say when they were exported, so an edit made in Anki since
 * then cannot be told apart from an older text.
 */
export async function planNoteEntries(
  entries: NoteEntry[],
  target: NoteUpdatePlanTarget
): Promise<NoteEntryPlan> {
  await requireActions(target, PLAN_ACTIONS);
  const ids = entries.flatMap(({ record }) => record.noteId ?? []);
  const existing = await readNotes(target, [...new Set(ids)]);
  const uses = new Map<number, number>();
  ids.forEach(id => uses.set(id, (uses.get(id) ?? 0) + 1));

  const updates: EntryUpdate[] = [];
  const unchanged: number[] = [];
  const blocked: NoteEntryPlan['blocked'] = [];
  const added: NoteEntry[] = [];
  for (const item of entries) {
    const { entry, record, hasTags } = item;
    const { noteId } = record;
    if (noteId === undefined) {
      added.push(item);
      continue;
    }
    const block = (reason: EntryBlockReason, detail?: string) =>
      blocked.push({ entry, noteId, reason, ...(detail ? { detail } : {}) });
    const note = existing.get(noteId);
    if (uses.get(noteId)! > 1) {
      block('repeated-id');
      continue;
    }
    if (!note) {
      block('missing');
      continue;
    }
    if (note.modelName !== record.modelName) {
      block('other-model', note.modelName);
      continue;
    }
    const unknown = Object.keys(record.fields).filter(
      name => !hasOwn(note.fields, name)
    );
    if (unknown.length > 0) {
      block('unknown-field', unknown.join(', '));
      continue;
    }
    const fields = Object.entries(record.fields)
      .filter(([name, after]) => !same(note.fields[name].value, after))
      .map(([name, after]) => ({
        name,
        before: note.fields[name].value,
        after,
      }));
    const first = Object.entries(note.fields).find(([, f]) => f.order === 0);
    if (fields.some(f => f.name === first?.[0] && f.after.trim() === '')) {
      block('empty-first-field');
      continue;
    }
    const tagsToAdd = tagsMissingFrom(note.tags, record.tags);
    const tagsToRemove = hasTags ? tagsMissingFrom(record.tags, note.tags) : [];
    if (fields.length + tagsToAdd.length + tagsToRemove.length === 0) {
      unchanged.push(noteId);
    } else {
      updates.push({
        entry,
        targetNoteId: noteId,
        fields,
        tagsToAdd,
        tagsToRemove,
      });
    }
  }

  const decks = await target.getDeckNames();
  const creates = await checkNewEntries(added, decks, target, blocked);
  const inFile = new Set(ids);
  const inDecks = new Set<number>();
  for (const deck of new Set(entries.map(({ record }) => record.deckName))) {
    (await target.findNotes(deckSearch(deck))).forEach(id => inDecks.add(id));
  }
  return {
    updates,
    creates,
    decksToCreate: [
      ...new Set(creates.map(({ record }) => record.deckName)),
    ].filter(deck => !decks.includes(deck)),
    unchanged,
    blocked: blocked.sort((a, b) => a.entry - b.entry),
    notInFile: [...inDecks].filter(id => !inFile.has(id)),
    canApply: blocked.length === 0,
  };
}

/** Returns the entries Anki would accept and adds the others to `blocked`. */
async function checkNewEntries(
  added: NoteEntry[],
  decks: string[],
  target: NoteUpdatePlanTarget,
  blocked: NoteEntryPlan['blocked']
): Promise<NoteEntry[]> {
  if (added.length === 0) {
    return [];
  }
  const models = new Set(await target.modelNames());
  const modelFields = new Map<string, string[]>();
  const firstFields = new Set<string>();
  const candidates: NoteEntry[] = [];
  for (const item of added) {
    const { entry, record } = item;
    const { modelName, fields } = record;
    if (!models.has(modelName)) {
      blocked.push({ entry, reason: 'no-model', detail: modelName });
      continue;
    }
    let expected = modelFields.get(modelName);
    if (!expected) {
      expected = await target.modelFieldNames(modelName);
      modelFields.set(modelName, expected);
    }
    const wrong = [
      ...expected.filter(name => !hasOwn(fields, name)),
      ...Object.keys(fields).filter(name => !expected.includes(name)),
    ];
    if (wrong.length > 0) {
      blocked.push({
        entry,
        reason: 'field-mismatch',
        detail: wrong.join(', '),
      });
      continue;
    }
    const key = JSON.stringify([
      modelName,
      fields[expected[0]].normalize('NFC'),
    ]);
    if (firstFields.has(key)) {
      blocked.push({ entry, reason: 'repeated-entry' });
      continue;
    }
    firstFields.add(key);
    candidates.push(item);
  }
  // AnkiConnect also answers "no" for a deck that does not exist yet. It looks
  // for duplicates in the whole collection, so another deck gives the answer.
  const substitute = candidates.every(({ record }) =>
    decks.includes(record.deckName)
  )
    ? ''
    : await target.defaultDeckName();
  const accepted: boolean[] = [];
  for (let i = 0; i < candidates.length; i += NOTES_PER_REQUEST) {
    accepted.push(
      ...(await target.canAddNotes(
        candidates.slice(i, i + NOTES_PER_REQUEST).map(({ record }) => ({
          deckName: decks.includes(record.deckName)
            ? record.deckName
            : substitute,
          modelName: record.modelName,
          fields: record.fields,
          tags: record.tags,
        }))
      ))
    );
  }
  return candidates.filter(({ entry }, i) => {
    if (accepted[i] !== true) {
      blocked.push({ entry, reason: 'duplicate-or-empty' });
    }
    return accepted[i] === true;
  });
}

/**
 * Writes a plan from `planNoteEntries`: first the updates, then the new notes.
 * Each note is read again right before, and refused if a field to replace
 * changed since planning. The first failure stops; nothing is rolled back.
 */
export async function applyNoteEntries(
  plan: NoteEntryPlan,
  target: NoteUpdateTarget
): Promise<NoteEntryResult> {
  if (!plan.canApply) {
    throw new Error('This plan has blocked entries and cannot be applied');
  }
  await requireActions(target, APPLY_ACTIONS);
  const result: NoteEntryResult = { updated: [], created: [] };
  let item = '';
  try {
    for (const update of plan.updates) {
      item = `note ${update.targetNoteId}`;
      await updateNote(update, target);
      result.updated.push(update.targetNoteId);
    }
    const decks = plan.creates.length > 0 ? await target.getDeckNames() : [];
    for (const { entry, record } of plan.creates) {
      item = `entry ${entry}`;
      const { deckName, modelName, fields, tags } = record;
      if (!decks.includes(deckName)) {
        await target.createDeck(deckName);
        decks.push(deckName);
      }
      const noteId = await target.addNote(deckName, modelName, fields, tags);
      result.created.push({ entry, noteId });
    }
  } catch (error) {
    result.failure = {
      item,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return result;
}

async function updateNote(
  { targetNoteId, fields, tagsToAdd, tagsToRemove }: EntryUpdate,
  target: Pick<NoteUpdateTarget, 'notesInfo' | 'updateNote'>
): Promise<void> {
  const [current] = await target.notesInfo([targetNoteId]);
  if (!current?.fields) {
    throw new Error('no longer exists in Anki');
  }
  const changed = fields.filter(
    field => current.fields[field.name]?.value !== field.before
  );
  if (changed.length > 0) {
    throw new Error(
      `changed in Anki after planning (${changed.map(f => f.name).join(', ')}); nothing was written to it`
    );
  }
  // Removing tags by name would, in some versions, also take their subtags.
  const kept = tagsMissingFrom(tagsToRemove, current.tags);
  await target.updateNote({
    id: targetNoteId,
    fields: Object.fromEntries(fields.map(f => [f.name, f.after])),
    ...(tagsToAdd.length + tagsToRemove.length > 0
      ? { tags: [...kept, ...tagsMissingFrom(kept, tagsToAdd)] }
      : {}),
  });

  // AnkiConnect reports success even when an open editor keeps the old text.
  const [written] = await target.notesInfo([targetNoteId]);
  const unsaved = fields.filter(
    field => !same(written?.fields?.[field.name]?.value, field.after)
  );
  if (unsaved.length > 0) {
    throw new Error(
      `Anki did not store the new text of ${unsaved.map(f => f.name).join(', ')}. Close the note in Anki's browser and editor, then try again`
    );
  }
}
