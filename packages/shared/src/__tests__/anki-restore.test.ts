import { describe, expect, it, vi } from 'vitest';
import type { NoteInfo } from '../anki-client';
import { applyRestore, planRestore } from '../anki-restore';

function anki(notes: Record<number, number | undefined>) {
  return {
    notesInfo: vi.fn(async (ids: number[]) =>
      ids.map(noteId =>
        noteId in notes
          ? ({ noteId, fields: {}, mod: notes[noteId] } as NoteInfo)
          : ({} as NoteInfo)
      )
    ),
    importPackage: vi.fn(async (_path: string) => true),
    importFileInAnki: vi.fn(async (_path: string) => undefined),
  };
}

describe('restoring a package', () => {
  it('sorts notes by what the import does with them', async () => {
    const notes = [1, 2, 3, 4, 5].map(id => ({ id, mod: 10 }));
    // An AnkiConnect without `mod` cannot tell which note is newer.
    const target = anki({ 2: 9, 3: 10, 4: 11, 5: undefined });
    expect(await planRestore(notes, target)).toEqual({
      missing: [1],
      updated: [2],
      kept: [3, 4, 5],
    });
  });

  it('reports the notes that came back', async () => {
    const notes: Record<number, number> = {};
    const target = anki(notes);
    const plan = { missing: [1, 2], updated: [], kept: [] };
    target.importPackage.mockImplementation(async () => {
      notes[1] = 10;
      return true;
    });
    expect(await applyRestore('a.apkg', plan, target)).toEqual({
      restored: [1],
      stillMissing: [2],
    });
    target.importPackage.mockResolvedValue(false);
    await expect(applyRestore('a.apkg', plan, target)).rejects.toThrow(
      'could not import'
    );
  });
});
