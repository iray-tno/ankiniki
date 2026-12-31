import { describe, expect, it } from 'vitest';
import type { AnkiConnectClient } from '../anki-client';
import {
  applyNoteEntries,
  parseNoteEntries,
  planNoteEntries,
} from '../anki-note-update';
import {
  applyUpdateUndo,
  createUpdateRecord,
  planUpdateUndo,
} from '../anki-update-undo';
import { fakeAnki } from './fake-anki';

/** Three Basic notes in "Deck_1", one of them in a subdeck. */
async function filled() {
  const { anki, state } = fakeAnki();
  await anki.createModel({
    modelName: 'Basic',
    inOrderFields: ['Front', 'Back'],
    css: '',
    isCloze: false,
    cardTemplates: [{ Name: 'Card 1', Front: '{{Front}}', Back: '{{Back}}' }],
  });
  const add = (deck: string, front: string, tags: string[]) =>
    anki.addNote(deck, 'Basic', { Front: front, Back: 'old' }, tags);
  const ids = [
    await add('Deck_1', 'one', ['a', 'a::b', 'mine']),
    await add('Deck_1::Sub', 'two', []),
    await add('Deck_1', 'three', []),
  ];
  anki.addNote.mockClear();
  const target = Object.assign(anki, {
    modelFieldNames: async () => ['Front', 'Back'],
    // As AnkiConnect: escaped, with subdecks.
    findNotes: async (query: string) => {
      const deck = /^deck:"(.*)"$/.exec(query)![1].replace(/\\(.)/g, '$1');
      return [...state.notes]
        .filter(([, note]) =>
          note.cards.some(id =>
            `${state.cards.get(id)!.deckName}::`.startsWith(`${deck}::`)
          )
        )
        .map(([id]) => id);
    },
  });
  // As AnkiConnect: "no" for a deck that does not exist.
  const canAdd = anki.canAddNotes.getMockImplementation()!;
  anki.canAddNotes.mockImplementation(async notes =>
    (await canAdd(notes)).map(
      (ok, i) => ok && state.decks.has(notes[i].deckName as string)
    )
  );
  const entry = (noteId: number | undefined, changes: object = {}) => ({
    ...(noteId === undefined ? {} : { noteId }),
    deckName: 'Deck_1',
    modelName: 'Basic',
    fields: { Front: 'one', Back: 'new' },
    ...changes,
  });
  const plan = (...records: unknown[]) =>
    planNoteEntries(
      parseNoteEntries(records),
      target as unknown as AnkiConnectClient
    );
  return { anki, target, state, ids, entry, plan };
}

describe('updating notes from edited records', () => {
  it('changes only differing fields and tags, and can be undone', async () => {
    const { target, state, ids, entry, plan } = await filled();
    const before = structuredClone([...state.notes]);
    const planned = await plan(
      entry(ids[0], { tags: ['A::b', 'mine', 'added'] }),
      entry(ids[1], { fields: { Front: 'two', Back: 'old' }, tags: [] })
    );
    expect(planned).toEqual({
      updates: [
        {
          entry: 1,
          targetNoteId: ids[0],
          fields: [{ name: 'Back', before: 'old', after: 'new' }],
          tagsToAdd: ['added'],
          tagsToRemove: ['a'],
        },
      ],
      creates: [],
      decksToCreate: [],
      unchanged: [ids[1]],
      blocked: [],
      notInFile: [ids[2]],
      canApply: true,
    });
    expect([...state.notes]).toEqual(before);

    const record = createUpdateRecord(planned.updates, 'deck.json');
    expect(await applyNoteEntries(planned, target)).toEqual({
      updated: [ids[0]],
      created: [],
    });
    const note = state.notes.get(ids[0])!;
    expect(note.fields).toEqual({ Front: 'one', Back: 'new' });
    expect(note.tags).toEqual(['a::b', 'mine', 'added']);

    const undo = await planUpdateUndo(record, target);
    await applyUpdateUndo(record, undo, target);
    note.tags.sort();
    expect([...state.notes]).toEqual(before);
  });

  it('leaves alone what an entry does not name', async () => {
    const { ids, entry, plan } = await filled();
    const { updates } = await plan(entry(ids[0], { fields: { Back: 'x' } }));
    expect(updates[0].fields.map(f => f.name)).toEqual(['Back']);
    expect(updates[0].tagsToRemove).toEqual([]);
  });

  it('creates entries without an ID, also in a new deck', async () => {
    const { anki, target, entry, plan } = await filled();
    const fields = { Front: 'four', Back: '' };
    const planned = await plan(
      entry(undefined, { deckName: 'New::Deck', fields, tags: ['t'] })
    );
    expect(planned.canApply).toBe(true);
    expect(planned.decksToCreate).toEqual(['New::Deck']);
    const result = await applyNoteEntries(planned, target);
    expect(result.created).toHaveLength(1);
    expect(anki.createDeck).toHaveBeenCalledExactlyOnceWith('New::Deck');
    expect(anki.addNote).toHaveBeenCalledExactlyOnceWith(
      'New::Deck',
      'Basic',
      fields,
      ['t']
    );
  });

  it('blocks everything it would have to guess about', async () => {
    const { target, ids, entry, plan } = await filled();
    const planned = await plan(
      entry(ids[0]),
      entry(ids[0]),
      entry(999),
      entry(ids[1], { modelName: 'Cloze' }),
      entry(ids[2], { fields: { Nope: 'x' } }),
      entry(undefined, { modelName: 'Nope' }),
      entry(undefined, { fields: { Front: 'x' } }),
      entry(undefined, { fields: { Front: 'y', Back: '' } }),
      entry(undefined, { fields: { Front: 'y', Back: 'z' } }),
      entry(undefined)
    );
    expect(planned.blocked.map(b => [b.entry, b.reason])).toEqual([
      [1, 'repeated-id'],
      [2, 'repeated-id'],
      [3, 'missing'],
      [4, 'other-model'],
      [5, 'unknown-field'],
      [6, 'no-model'],
      [7, 'field-mismatch'],
      [9, 'repeated-entry'],
      [10, 'duplicate-or-empty'],
    ]);
    await expect(applyNoteEntries(planned, target)).rejects.toThrow('blocked');

    const empty = await plan(entry(ids[0], { fields: { Front: ' ' } }));
    expect(empty.blocked[0].reason).toBe('empty-first-field');
  });

  it('stops at a note edited after planning, or that keeps its text', async () => {
    const { anki, target, state, ids, entry, plan } = await filled();
    const planned = await plan(
      entry(ids[0]),
      entry(ids[1], { fields: { Back: 'new' } }),
      entry(ids[2], { fields: { Back: 'new' } })
    );
    state.notes.get(ids[1])!.fields.Back = 'edited';
    const stopped = await applyNoteEntries(planned, target);
    expect(stopped.updated).toEqual([ids[0]]);
    expect(stopped.failure?.item).toBe(`note ${ids[1]}`);
    expect(stopped.failure?.message).toContain('changed in Anki');
    expect(state.notes.get(ids[1])!.fields.Back).toBe('edited');
    expect(state.notes.get(ids[2])!.fields.Back).toBe('old');

    const last = await plan(entry(ids[2], { fields: { Back: 'new' } }));
    anki.updateNote.mockResolvedValueOnce(undefined);
    expect((await applyNoteEntries(last, target)).failure?.message).toContain(
      'did not store'
    );
    anki.supportedActions.mockResolvedValueOnce([]);
    await expect(applyNoteEntries(last, target)).rejects.toThrow('updateNote');
  });

  it('refuses files that are not exported notes', () => {
    expect(() => parseNoteEntries({ cards: [] })).toThrow('array of notes');
    expect(() => parseNoteEntries([{ front: 'a', back: 'b' }])).toThrow(
      'Entry 1'
    );
    const note = { deckName: 'D', modelName: 'Basic', fields: { Front: 'a' } };
    expect(() => parseNoteEntries([{ ...note, tags: ['a b'] }])).toThrow(
      'not one tag'
    );
  });
});
