import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  applyExchangeArchiveUpdate,
  planExchangeArchiveUpdate,
} from '../anki-exchange-update';
import {
  UpdateRecordSchema,
  applyUpdateUndo,
  createUpdateRecord,
  nothingToUndo,
  planUpdateUndo,
} from '../anki-update-undo';
import { archive, exchange, fakeAnki, sha256 } from './fake-anki';

/** An Anki whose Basic note was just updated, and the record of it. */
async function updated() {
  const { anki, state } = fakeAnki();
  const source = archive();
  const first = await planExchangeArchiveUpdate(source, anki, sha256);
  await applyExchangeArchiveUpdate(source, first, anki);
  const model = source.notes.find(n => 'Back' in n.fields)!.modelName;
  const note = [...state.notes.values()].find(n => n.modelName === model)!;
  note.tags.push('mine');
  const old = structuredClone(note);

  const changed = source.notes.find(n => n.modelName === model)!;
  changed.fields.Back = 'new back';
  changed.tags.push('extra');
  const plan = await planExchangeArchiveUpdate(source, anki, sha256);
  const record = createUpdateRecord(plan.updates, 'archive.zip');
  return { anki, note, old, source, plan, record };
}

describe('undoing an update', () => {
  it('plans the shared fixture', async () => {
    const { record, anki, plan } = JSON.parse(
      readFileSync(new URL('update-records/undo.json', exchange), 'utf8')
    );
    expect(
      await planUpdateUndo(UpdateRecordSchema.parse(record), {
        notesInfo: vi.fn(async () => anki),
      })
    ).toEqual(plan);
  });

  it('restores the text and removes only the added tags', async () => {
    const { anki, note, old, source, plan, record } = await updated();
    // Recorded, but not written yet.
    expect(nothingToUndo(await planUpdateUndo(record, anki))).toBe(true);
    await applyExchangeArchiveUpdate(source, plan, anki);
    expect(note.fields.Back).toBe('new back');

    const undo = await planUpdateUndo(UpdateRecordSchema.parse(record), anki);
    expect(await applyUpdateUndo(record, undo, anki)).toEqual({
      undone: [plan.updates[0].targetNoteId],
    });
    expect(note).toEqual(old);
    expect(nothingToUndo(await planUpdateUndo(record, anki))).toBe(true);
  });

  it('writes nothing to a note that changes after planning', async () => {
    const { anki, note, source, plan, record } = await updated();
    await applyExchangeArchiveUpdate(source, plan, anki);
    const undo = await planUpdateUndo(record, anki);
    note.tags.push('later');
    const result = await applyUpdateUndo(record, undo, anki);
    expect(result.undone).toEqual([]);
    expect(result.failure?.message).toContain('changed in Anki after planning');
    expect(anki.updateNote).not.toHaveBeenCalled();
  });

  it('reports text that Anki did not store, and an old AnkiConnect', async () => {
    const { anki, source, plan, record } = await updated();
    await applyExchangeArchiveUpdate(source, plan, anki);
    const undo = await planUpdateUndo(record, anki);
    anki.updateNote.mockResolvedValueOnce(undefined);
    const result = await applyUpdateUndo(record, undo, anki);
    expect(result.failure?.message).toContain('did not store the old text');
    anki.supportedActions.mockResolvedValueOnce([]);
    await expect(applyUpdateUndo(record, undo, anki)).rejects.toThrow(
      'updateNote'
    );
  });

  it('refuses records of another format', () => {
    expect(UpdateRecordSchema.safeParse({ version: 2 }).success).toBe(false);
  });
});
