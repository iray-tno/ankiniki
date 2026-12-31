import { z } from 'zod';
import type { AnkiConnectClient, NoteInfo } from './anki-client';
import type { NoteUpdate } from './anki-exchange-update';

/**
 * What an update is about to replace, saved before it writes. Undoing needs no
 * note of how far the update got: a field that still holds `after` was written
 * and not touched since, and one that holds `before` needs nothing.
 */
export const UpdateRecordSchema = z.object({
  format: z.literal('ankiniki-update-record'),
  /**
   * 2 when the update removed tags. An app that only knows 1 would forget them
   * and still call the update undone.
   */
  version: z.union([z.literal(1), z.literal(2)]),
  createdAt: z.iso.datetime(),
  /** Name of the file the update came from. */
  source: z.string(),
  /** Set once nothing of this update is left to undo. */
  undoneAt: z.iso.datetime().optional(),
  notes: z
    .array(
      z.object({
        noteId: z.int().positive(),
        fields: z.array(
          z.object({ name: z.string(), before: z.string(), after: z.string() })
        ),
        tagsAdded: z.array(z.string()),
        tagsRemoved: z.array(z.string()).optional(),
      })
    )
    .min(1),
});

export type UpdateRecord = z.infer<typeof UpdateRecordSchema>;
type RecordedNote = UpdateRecord['notes'][number];

/** What is recorded of an update, whichever kind of file it came from. */
export type RecordableUpdate = Pick<
  NoteUpdate,
  'targetNoteId' | 'fields' | 'tagsToAdd'
> & { tagsToRemove?: string[] };

export interface NoteUndo {
  noteId: number;
  /** `before` is the text now in Anki, `after` the text put back. */
  fields: Array<{ name: string; before: string; after: string }>;
  tagsToRemove: string[];
  tagsToAdd: string[];
  /** The tags of the note afterwards. */
  tags: string[];
}

export interface UndoPlan {
  undos: NoteUndo[];
  /** Notes that are already as they were before the update. */
  unchanged: number[];
  /** Notes left alone. `fields` were edited in Anki after the update. */
  skipped: Array<
    | { noteId: number; reason: 'edited'; fields: string[] }
    | { noteId: number; reason: 'missing' }
  >;
}

export interface UndoResult {
  undone: number[];
  /** Everything in `undone` was already written. */
  failure?: { noteId: number; message: string };
}

export type UndoTarget = Pick<
  AnkiConnectClient,
  'supportedActions' | 'notesInfo' | 'updateNote'
>;

const NOTES_PER_REQUEST = 500;

/** Anki stores note text in NFC, so other forms are not a difference. */
const same = (a: string | undefined, b: string) =>
  a !== undefined && a.normalize('NFC') === b.normalize('NFC');

export function createUpdateRecord(
  updates: RecordableUpdate[],
  source: string,
  now = new Date()
): UpdateRecord {
  return {
    format: 'ankiniki-update-record',
    version: updates.some(update => update.tagsToRemove?.length) ? 2 : 1,
    createdAt: now.toISOString(),
    source,
    notes: updates.map(
      ({ targetNoteId, fields, tagsToAdd, tagsToRemove = [] }) => ({
        noteId: targetNoteId,
        fields,
        tagsAdded: tagsToAdd,
        ...(tagsToRemove.length > 0 ? { tagsRemoved: tagsToRemove } : {}),
      })
    ),
  };
}

/** Whether undoing would put back or remove nothing more. */
export const nothingToUndo = (plan: UndoPlan) =>
  plan.undos.length === 0 && plan.skipped.length === 0;

function planNote(
  recorded: RecordedNote,
  note: NoteInfo | undefined
): NoteUndo | UndoPlan['skipped'][number] {
  const { noteId } = recorded;
  if (!note?.fields) {
    return { noteId, reason: 'missing' };
  }
  const now = (name: string) => note.fields[name]?.value;
  const edited = recorded.fields.filter(
    field =>
      !same(now(field.name), field.after) &&
      !same(now(field.name), field.before)
  );
  if (edited.length > 0) {
    return {
      noteId,
      reason: 'edited',
      fields: edited.map(field => field.name),
    };
  }
  // Anki ignores case when comparing tags.
  const added = new Set(recorded.tagsAdded.map(tag => tag.toLowerCase()));
  const present = new Set(note.tags.map(tag => tag.toLowerCase()));
  const tagsToAdd = (recorded.tagsRemoved ?? []).filter(
    tag => !present.has(tag.toLowerCase())
  );
  return {
    noteId,
    fields: recorded.fields
      .filter(field => !same(now(field.name), field.before))
      .map(({ name, before }) => ({ name, before: now(name)!, after: before })),
    tagsToRemove: note.tags.filter(tag => added.has(tag.toLowerCase())),
    tagsToAdd,
    tags: [
      ...note.tags.filter(tag => !added.has(tag.toLowerCase())),
      ...tagsToAdd,
    ],
  };
}

/**
 * Works out what undoing an update would change, reading only. A note is left
 * alone as a whole if any text the update wrote was edited since; edits of
 * other fields and other tags are kept.
 */
export async function planUpdateUndo(
  record: UpdateRecord,
  target: Pick<UndoTarget, 'notesInfo'>
): Promise<UndoPlan> {
  const notes = new Map<number, NoteInfo>();
  for (let i = 0; i < record.notes.length; i += NOTES_PER_REQUEST) {
    const ids = record.notes.slice(i, i + NOTES_PER_REQUEST);
    for (const note of await target.notesInfo(ids.map(n => n.noteId))) {
      if (note?.fields) {
        notes.set(note.noteId, note);
      }
    }
  }
  const plan: UndoPlan = { undos: [], unchanged: [], skipped: [] };
  for (const recorded of record.notes) {
    const planned = planNote(recorded, notes.get(recorded.noteId));
    if ('reason' in planned) {
      plan.skipped.push(planned);
    } else if (
      planned.fields.length +
        planned.tagsToRemove.length +
        planned.tagsToAdd.length ===
      0
    ) {
      plan.unchanged.push(planned.noteId);
    } else {
      plan.undos.push(planned);
    }
  }
  return plan;
}

/**
 * Writes a plan from `planUpdateUndo`. Each note is read again right before,
 * and the first one that changed since planning, or that fails, stops.
 */
export async function applyUpdateUndo(
  record: UpdateRecord,
  plan: UndoPlan,
  target: UndoTarget
): Promise<UndoResult> {
  const result: UndoResult = { undone: [] };
  if (!(await target.supportedActions(['updateNote'])).includes('updateNote')) {
    throw new Error(
      'This AnkiConnect cannot undo an update. Update the AnkiConnect add-on. Unsupported actions: updateNote'
    );
  }
  for (const undo of plan.undos) {
    const { noteId, fields, tagsToRemove, tagsToAdd, tags } = undo;
    try {
      const recorded = record.notes.find(note => note.noteId === noteId)!;
      const current = await planUpdateUndo(
        { ...record, notes: [recorded] },
        target
      );
      if (JSON.stringify(current.undos) !== JSON.stringify([undo])) {
        throw new Error(
          'changed in Anki after planning; nothing was written to it'
        );
      }
      // Removing tags by name would, in some versions, also take their subtags.
      await target.updateNote({
        id: noteId,
        fields: Object.fromEntries(fields.map(f => [f.name, f.after])),
        ...(tagsToRemove.length + tagsToAdd.length > 0 ? { tags } : {}),
      });
      // AnkiConnect reports success even when an open editor keeps the old text.
      const [written] = await target.notesInfo([noteId]);
      const kept = fields.filter(
        field => !same(written?.fields?.[field.name]?.value, field.after)
      );
      if (kept.length > 0) {
        throw new Error(
          `Anki did not store the old text of ${kept.map(f => f.name).join(', ')}. Close the note in Anki's browser and editor, then try again`
        );
      }
      result.undone.push(noteId);
    } catch (error) {
      result.failure = {
        noteId,
        message: error instanceof Error ? error.message : String(error),
      };
      break;
    }
  }
  return result;
}
