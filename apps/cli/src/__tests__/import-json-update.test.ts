import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runJsonUpdate } from '../commands/import';
import { runUndo } from '../commands/undo';
import { listUpdateRecords } from '../update-records';

let root: string;
let file: string;
const previousExitCode = process.exitCode;

const output = () =>
  [...vi.mocked(console.log).mock.calls, ...vi.mocked(console.error).mock.calls]
    .map(call => call.join(' '))
    .join('\n');

/** An Anki with Basic notes 1 to 13 in the deck "D". */
function fakeAnki() {
  const notes = Array.from({ length: 13 }, (_, i) => ({
    noteId: i + 1,
    modelName: 'Basic',
    tags: ['old'],
    fields: {
      Front: { value: `front ${i + 1}`, order: 0 },
      Back: { value: 'back', order: 1 },
    } as Record<string, { value: string; order: number }>,
    cards: [i + 101],
  }));
  const anki = {
    supportedActions: vi.fn(async (actions: string[]) => actions),
    getDeckNames: vi.fn(async () => ['D']),
    defaultDeckName: vi.fn(async () => 'Default'),
    modelNames: vi.fn(async () => ['Basic']),
    modelFieldNames: vi.fn(async () => ['Front', 'Back']),
    findNotes: vi.fn(async () => notes.map(n => n.noteId)),
    notesInfo: vi.fn(async (ids: number[]) =>
      structuredClone(ids.map(id => notes.find(n => n.noteId === id) ?? {}))
    ),
    canAddNotes: vi.fn(async (input: unknown[]) => input.map(() => true)),
    findCards: vi.fn(async (query: string) =>
      query.startsWith('nid:') ? [101] : []
    ),
    cardsInfo: vi.fn(async () => [{ cardId: 101, deckName: 'D' }]),
    exportPackage: vi.fn(async () => false),
    createDeck: vi.fn(async () => 1),
    addNote: vi.fn(async () => 99),
    updateNote: vi.fn(
      async (edit: {
        id: number;
        fields: Record<string, string>;
        tags?: string[];
      }) => {
        const note = notes.find(n => n.noteId === edit.id)!;
        for (const [name, value] of Object.entries(edit.fields)) {
          note.fields[name].value = value;
        }
        note.tags = edit.tags ?? note.tags;
      }
    ),
  };
  return {
    notes,
    anki: anki as unknown as Parameters<typeof runJsonUpdate>[2] & typeof anki,
  };
}

const entry = (changes: object) => ({
  deckName: 'D',
  modelName: 'Basic',
  tags: ['old'],
  fields: { Front: 'front 1', Back: 'back' },
  ...changes,
});
const write = (...entries: object[]) =>
  fs.writeFileSync(file, JSON.stringify(entries));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-json-update-'));
  file = path.join(root, 'deck.json');
  vi.stubEnv('ANKINIKI_UPDATES_PATH', path.join(root, 'updates'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
  process.exitCode = previousExitCode;
});

describe('note import <file>.json --update', () => {
  it('shows every change, asks, writes, and can be undone', async () => {
    const { anki, notes } = fakeAnki();
    const old = structuredClone(notes);
    write(
      entry({
        noteId: 1,
        tags: ['new'],
        fields: { Front: 'front 1', Back: 'better' },
      }),
      entry({ deckName: 'E', fields: { Front: 'added', Back: '' } })
    );
    const confirm = vi.fn(async () => false);
    await runJsonUpdate(file, { preview: true }, anki, confirm);
    expect(confirm).not.toHaveBeenCalled();
    const text = output();
    expect(text).toContain('1 to update, 1 to add, 0 unchanged, 0 blocked');
    expect(text).toMatch(/Back:\n\s+- "back"\n\s+\+ "better"/);
    expect(text).toMatch(/tags: - old\n\s+tags: \+ new/);
    expect(text).toContain('entry 2 → E (new deck): "added"');
    expect(text).toMatch(/12 note\(s\) .* 11 and 2 more/);

    await runJsonUpdate(file, {}, anki, confirm);
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining('Change 1 existing note?')
    );
    expect(notes).toEqual(old);
    expect(anki.addNote).not.toHaveBeenCalled();

    await runJsonUpdate(file, { yes: true }, anki);
    expect(notes[0].fields.Back.value).toBe('better');
    expect(notes[0].tags).toEqual(['new']);
    expect(output()).toContain('Updated 1 note(s), added 1 note(s)');
    expect(listUpdateRecords().records[0].record.source).toBe('deck.json');

    await runUndo(undefined, { yes: true }, anki);
    expect(notes).toEqual(old);
    expect(output()).toContain('tags: + old');
    expect(process.exitCode).toBeUndefined();
  });

  it('changes nothing when an entry is blocked or the backup fails', async () => {
    const { anki } = fakeAnki();
    const change = entry({ noteId: 1, fields: { Back: 'better' } });
    write(change, entry({ noteId: 50 }));
    await runJsonUpdate(file, { yes: true }, anki);
    expect(process.exitCode).toBe(1);
    expect(output()).toContain('entry 2 (note 50): no longer in Anki');

    process.exitCode = undefined;
    write(change);
    await runJsonUpdate(file, { yes: true, backup: root }, anki);
    expect(process.exitCode).toBe(1);
    expect(output()).toContain('The backup failed');
    expect(anki.updateNote).not.toHaveBeenCalled();
    expect(listUpdateRecords().records).toEqual([]);
  });

  it('says when nothing differs, and refuses options it cannot honor', async () => {
    const { anki } = fakeAnki();
    write(entry({ noteId: 1 }));
    await runJsonUpdate(file, {}, anki);
    expect(output()).toContain('Nothing to write');
    await expect(
      runJsonUpdate(file, { overwriteNewer: true }, anki)
    ).rejects.toThrow('archives only');
    await expect(runJsonUpdate(file, { deck: 'X' }, anki)).rejects.toThrow(
      '--deck'
    );
  });
});
