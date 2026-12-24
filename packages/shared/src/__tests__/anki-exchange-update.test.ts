import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { NoteInfo } from '../anki-client';
import type { ExchangeArchive } from '../anki-exchange-archive';
import {
  applyExchangeArchiveUpdate,
  planExchangeArchiveUpdate,
  type ExchangeUpdateOptions,
} from '../anki-exchange-update';
import {
  archive,
  exchange,
  fakeAnki,
  importScenario,
  sha256,
} from './fake-anki';

const BASIC = 1700000000001;
const CLOZE = 1700000000002;
const CUSTOM = 1700000000003;

/** An Anki that already holds the fixture, under other note IDs. */
async function filled() {
  const { anki, state } = fakeAnki();
  const source = archive();
  const plan = await planExchangeArchiveUpdate(source, anki, sha256);
  // Nothing exists yet, so an update creates everything.
  expect(plan.updates).toEqual([]);
  const result = await applyExchangeArchiveUpdate(source, plan, anki);
  expect(result.failure).toBeUndefined();
  const ids = new Map(result.notesAdded.map(n => [n.sourceNoteId, n.noteId]));
  const decks = [...state.cards.values()].map(card => card.deckName);
  Object.values(anki).forEach(mock => mock.mockClear());
  const planFor = (from: ExchangeArchive, options?: ExchangeUpdateOptions) =>
    planExchangeArchiveUpdate(from, anki, sha256, options);
  const noteFor = (id: number) => state.notes.get(ids.get(id)!)!;
  const expectNoWrites = () => {
    for (const name of [
      'createModel',
      'createDeck',
      'storeMediaFile',
      'addNote',
      'changeDeck',
      'updateNoteFields',
      'addTags',
    ] as const) {
      expect(anki[name]).not.toHaveBeenCalled();
    }
  };
  return { anki, state, ids, decks, planFor, noteFor, expectNoWrites };
}

function edited(edit: (source: ExchangeArchive) => void): ExchangeArchive {
  const source = archive();
  edit(source);
  return source;
}

const note = (source: ExchangeArchive, id: number) =>
  source.notes.find(n => n.noteId === id)!;

describe('updating from an exchange archive', () => {
  it('leaves notes with the same content alone', async () => {
    const { planFor, expectNoWrites, anki } = await filled();
    const plan = await planFor(archive());
    expect(plan).toMatchObject({
      updates: [],
      unchanged: [BASIC, CLOZE, CUSTOM],
      blocked: [],
      canApply: true,
    });
    expect(plan.create.notes).toEqual([]);
    expect(plan.create.decks).toEqual([]);
    const result = await applyExchangeArchiveUpdate(archive(), plan, anki);
    expect(result.notesUpdated).toEqual([]);
    expectNoWrites();
  });

  it('replaces differing fields, adds tags, and creates what is missing', async () => {
    const { anki, state, ids, decks, planFor, noteFor } = await filled();
    noteFor(BASIC).tags.push('mine');
    state.notes.delete(ids.get(CUSTOM)!);
    const before = noteFor(BASIC).fields.Back;
    const source = edited(s => {
      note(s, BASIC).fields.Back = 'new back';
      note(s, BASIC).tags.push('CODE', 'extra');
    });

    const plan = await planFor(source);
    expect(plan.canApply).toBe(true);
    expect(plan.updates).toEqual([
      {
        noteId: BASIC,
        targetNoteId: ids.get(BASIC),
        matchedBy: 'first-field',
        fields: [{ name: 'Back', before, after: 'new back' }],
        // "CODE" is the same tag as "code" in Anki.
        tagsToAdd: ['extra'],
      },
    ]);
    expect(plan.unchanged).toEqual([CLOZE]);
    expect(plan.create.notes.map(n => n.noteId)).toEqual([CUSTOM]);

    const result = await applyExchangeArchiveUpdate(source, plan, anki);
    expect(result.failure).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(result.notesUpdated).toEqual([
      { sourceNoteId: BASIC, noteId: ids.get(BASIC) },
    ]);
    expect(result.notesAdded).toHaveLength(1);
    // Only the differing field is sent.
    expect(anki.updateNoteFields).toHaveBeenCalledExactlyOnceWith(
      ids.get(BASIC),
      { Back: 'new back' }
    );
    expect(noteFor(BASIC).tags).toEqual(['code', '日本語', 'mine', 'extra']);
    expect(
      [...state.cards.values()].map(c => c.deckName).slice(0, decks.length)
    ).toEqual(decks);
    expect((await planFor(source)).unchanged).toHaveLength(3);
  });

  it('matches by note ID when the first field changed', async () => {
    const { state, ids, planFor } = await filled();
    const id = ids.get(BASIC)!;
    state.notes.set(BASIC, state.notes.get(id)!);
    state.notes.delete(id);
    const source = edited(s => (note(s, BASIC).fields.Front = 'renamed'));
    const plan = await planFor(source);
    expect(plan.updates).toMatchObject([
      { targetNoteId: BASIC, matchedBy: 'id', fields: [{ name: 'Front' }] },
    ]);
    expect(plan.create.notes).toEqual([]);
  });

  it('blocks notes that could be more than one note', async () => {
    const { state, planFor, noteFor } = await filled();
    // The same first field twice in Anki.
    state.notes.set(5000, structuredClone(noteFor(BASIC)));
    // Two archive notes for one note in Anki.
    const source = edited(s => {
      const copy = structuredClone(note(s, CLOZE));
      s.notes.push({ ...copy, noteId: 9 });
      s.cards.push({ ...s.cards[2], cardId: 9, noteId: 9 });
    });
    const plan = await planFor(source);
    expect(plan.blocked).toEqual([
      { noteId: BASIC, reason: 'ambiguous' },
      { noteId: CLOZE, reason: 'ambiguous' },
      { noteId: 9, reason: 'ambiguous' },
    ]);
    expect(plan.canApply).toBe(false);
  });

  it('does not overwrite later edits unless asked to', async () => {
    const { anki, planFor, noteFor, expectNoWrites } = await filled();
    const source = edited(s => {
      note(s, BASIC).fields.Back = 'from the archive';
      note(s, CLOZE).fields['Back Extra'] = 'from the archive';
      note(s, CUSTOM).tags.push('extra');
    });
    const createdAt = Date.parse(source.manifest.createdAt) / 1000;
    noteFor(BASIC).mod = createdAt + 1;
    noteFor(CUSTOM).mod = createdAt + 1;
    // Older AnkiConnect versions do not report `mod`.
    delete (noteFor(CLOZE) as { mod?: number }).mod;

    const plan = await planFor(source);
    expect(plan.blocked).toEqual([
      { noteId: BASIC, reason: 'newer-in-anki' },
      { noteId: CLOZE, reason: 'age-unknown' },
    ]);
    // Adding a tag loses nothing.
    expect(plan.updates.map(u => u.noteId)).toEqual([CUSTOM]);
    await expect(
      applyExchangeArchiveUpdate(source, plan, anki)
    ).rejects.toThrow(/cannot be applied/);
    expectNoWrites();

    // The format accepts dates that do not exist; nothing is older than those.
    const undated = structuredClone(source);
    undated.manifest.createdAt = '2026-13-01T00:00:00Z';
    expect((await planFor(undated)).blocked).toEqual([
      { noteId: BASIC, reason: 'age-unknown' },
      { noteId: CLOZE, reason: 'age-unknown' },
    ]);

    const forced = await planFor(source, { overwriteNewer: true });
    expect(forced.updates).toHaveLength(3);
    expect(forced.canApply).toBe(true);
  });

  it('refuses changed note types and media, and an emptied first field', async () => {
    const { state, planFor } = await filled();
    state.models[0].css = 'changed';
    state.media.set('diagram.svg', Buffer.from('<svg/>').toString('base64'));
    const plan = await planFor(archive());
    expect(plan.blocked).toEqual([{ noteId: BASIC, reason: 'model-conflict' }]);
    expect(plan.create.summary.mediaConflicts).toBe(1);
    expect(plan.canApply).toBe(false);

    const { state: other, ids, planFor: planOther } = await filled();
    other.notes.set(BASIC, other.notes.get(ids.get(BASIC)!)!);
    other.notes.delete(ids.get(BASIC)!);
    const emptied = edited(s => (note(s, BASIC).fields.Front = ''));
    expect((await planOther(emptied)).blocked).toEqual([
      { noteId: BASIC, reason: 'duplicate-or-empty' },
    ]);
  });

  it('stops at a note that changed after planning', async () => {
    const { anki, planFor, noteFor } = await filled();
    const source = edited(s => {
      note(s, BASIC).fields.Back = 'one';
      note(s, CLOZE).fields['Back Extra'] = 'two';
    });
    const plan = await planFor(source);
    noteFor(CLOZE).fields['Back Extra'] = 'typed meanwhile';
    const result = await applyExchangeArchiveUpdate(source, plan, anki);
    expect(result.notesUpdated).toHaveLength(1);
    expect(result.failure).toEqual({
      step: 'update',
      item: `note ${CLOZE}`,
      message:
        'changed in Anki after planning (Back Extra); nothing was written to it',
    });
    expect(noteFor(CLOZE).fields['Back Extra']).toBe('typed meanwhile');
  });

  it('notices when Anki keeps the old text', async () => {
    const { anki, planFor } = await filled();
    const source = edited(s => (note(s, BASIC).fields.Back = 'new'));
    const plan = await planFor(source);
    anki.updateNoteFields.mockImplementation(async () => {});
    const result = await applyExchangeArchiveUpdate(source, plan, anki);
    expect(result.notesUpdated).toEqual([]);
    expect(result.failure?.message).toMatch(/did not store.*Back.*browser/);
  });

  it('warns when the cards do not match, and ignores Unicode forms', async () => {
    const { anki, planFor, noteFor } = await filled();
    const source = edited(s => {
      note(s, CLOZE).fields.Text += ' {{c3::lifetimes}}';
      note(s, CLOZE).fields['Back Extra'] = 'x';
      note(s, CUSTOM).fields.Source = 'e\u0301';
    });
    noteFor(CUSTOM).fields.Source = '\u00e9';
    // Without an ID match the changed first field makes this a new note.
    expect((await planFor(source)).create.notes).toHaveLength(1);
    source.notes = source.notes.map(n =>
      n.noteId === CLOZE
        ? { ...n, fields: { ...n.fields, Text: noteFor(CLOZE).fields.Text } }
        : n
    );
    source.cards.push({ ...source.cards[3], cardId: 9, ord: 2 });
    const plan = await planFor(source);
    expect(plan.unchanged).toEqual([BASIC, CUSTOM]);
    const result = await applyExchangeArchiveUpdate(source, plan, anki);
    expect(result.warnings).toEqual([
      `note ${CLOZE}: Anki generated card ordinals [0, 1], archive has [0, 1, 2]`,
    ]);
  });

  it('checks AnkiConnect before reading and before writing', async () => {
    const { anki, planFor, expectNoWrites } = await filled();
    const plan = await planFor(archive());
    const without = (missing: string) =>
      anki.supportedActions.mockImplementation(async (actions: string[]) =>
        actions.filter(action => action !== missing)
      );
    without('updateNoteFields');
    await expect(
      applyExchangeArchiveUpdate(archive(), plan, anki)
    ).rejects.toThrow(/cannot apply an archive update[\s\S]*updateNoteFields/);
    without('findNotes');
    anki.findNotes.mockClear();
    await expect(planFor(archive())).rejects.toThrow(
      /cannot plan an archive update[\s\S]*findNotes/
    );
    expect(anki.findNotes).not.toHaveBeenCalled();
    expectNoWrites();
  });

  // The Rust core compares its plans with the same files.
  // UPDATE_EXCHANGE_EXPECTED=1 rewrites them after an intended change.
  it.each([
    'updates',
    'blocked',
    'overwrite-newer',
    'conflicts',
    'interop-edge-cases',
  ])('plans the shared scenario %s as recorded', async name => {
    const scenario = JSON.parse(
      readFileSync(new URL(`update-plans/${name}.json`, exchange), 'utf8')
    ) as { importPlan: string; overwriteNewer: boolean; notes: NoteInfo[] };
    const { archive: source, anki } = importScenario(scenario.importPlan);
    const { notes, overwriteNewer } = scenario;
    const plan = await planExchangeArchiveUpdate(
      source,
      {
        ...anki,
        findNotes: async query =>
          notes.filter(n => query.includes(n.modelName)).map(n => n.noteId),
        notesInfo: async ids => notes.filter(n => ids.includes(n.noteId)),
      },
      sha256,
      { overwriteNewer }
    );
    const expectedFile = new URL(
      `update-plans/expected/${name}.json`,
      exchange
    );
    if (process.env.UPDATE_EXCHANGE_EXPECTED) {
      writeFileSync(expectedFile, `${JSON.stringify(plan, null, 2)}\n`);
    }
    expect(plan).toEqual(JSON.parse(readFileSync(expectedFile, 'utf8')));
  });

  it('escapes note type names in the search and checks the answer', async () => {
    const { anki, planFor, state } = await filled();
    const name = 'A_b*"c\\d: e';
    const old = state.models[0].name;
    state.models[0].name = name;
    const source = edited(s => {
      s.models.find(m => m.name === old)!.name = name;
      note(s, BASIC).modelName = name;
    });
    // Answers with every note, as an unescaped wildcard would.
    anki.findNotes.mockImplementation(async () => [...state.notes.keys()]);
    [...state.notes.values()][0].modelName = name;
    const plan = await planFor(source);
    expect(anki.findNotes).toHaveBeenCalledWith(
      '"note:A\\_b\\*\\"c\\\\d\\: e"'
    );
    expect(plan.unchanged).toHaveLength(3);
  });
});
