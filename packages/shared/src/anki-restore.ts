import type { AnkiConnectClient } from './anki-client';

/** A note in an `.apkg`. */
export interface PackageNote {
  id: number;
  /** Last edit in seconds since 1970. */
  mod: number;
}

/**
 * What `importPackage` does with each note of a package. AnkiConnect imports
 * with scheduling and with "update notes: if newer"; it takes no options. This
 * compares note IDs, Anki compares GUIDs: the two agree for a package that was
 * made from the same collection.
 */
export interface RestorePlan {
  /** Not in Anki: these come back with their scheduling and history. */
  missing: number[];
  /** In Anki with an older edit: their text is replaced, nothing else. */
  updated: number[];
  /** In Anki and not older: these stay entirely as they are. */
  kept: number[];
}

export type RestoreTarget = Pick<
  AnkiConnectClient,
  'notesInfo' | 'importPackage' | 'importFileInAnki'
>;

const NOTES_PER_REQUEST = 500;

async function notesInAnki(
  ids: number[],
  target: Pick<RestoreTarget, 'notesInfo'>
): Promise<Map<number, number | undefined>> {
  const found = new Map<number, number | undefined>();
  for (let i = 0; i < ids.length; i += NOTES_PER_REQUEST) {
    const notes = await target.notesInfo(ids.slice(i, i + NOTES_PER_REQUEST));
    for (const note of notes) {
      if (note?.fields) {
        found.set(note.noteId, note.mod);
      }
    }
  }
  return found;
}

export async function planRestore(
  notes: PackageNote[],
  target: Pick<RestoreTarget, 'notesInfo'>
): Promise<RestorePlan> {
  const found = await notesInAnki(
    notes.map(note => note.id),
    target
  );
  const plan: RestorePlan = { missing: [], updated: [], kept: [] };
  for (const { id, mod } of notes) {
    const current = found.get(id);
    if (!found.has(id)) {
      plan.missing.push(id);
    } else if (current !== undefined && mod > current) {
      plan.updated.push(id);
    } else {
      plan.kept.push(id);
    }
  }
  return plan;
}

/** Imports the package and returns which missing notes are in Anki now. */
export async function applyRestore(
  path: string,
  plan: RestorePlan,
  target: RestoreTarget
): Promise<{ restored: number[]; stillMissing: number[] }> {
  if (!(await target.importPackage(path))) {
    throw new Error('Anki could not import the package');
  }
  const found = await notesInAnki(plan.missing, target);
  return {
    restored: plan.missing.filter(id => found.has(id)),
    stillMissing: plan.missing.filter(id => !found.has(id)),
  };
}
