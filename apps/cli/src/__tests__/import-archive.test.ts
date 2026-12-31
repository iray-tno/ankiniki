import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import {
  buildExchangeArchiveFiles,
  type ExchangeArchiveInput,
} from '@ankiniki/shared';
import { readExchangeArchiveZip, runArchiveImport } from '../commands/import';
import { sha256Hex, zipArchiveFiles } from '../commands/export';
import { runUndo } from '../commands/undo';
import { listUpdateRecords } from '../update-records';

const fixtureDir = new URL(
  '../../../../docs/examples/exchange/basic-archive/',
  import.meta.url
);
const fixture = JSON.parse(
  fs.readFileSync(new URL('input.json', fixtureDir), 'utf8')
) as Omit<ExchangeArchiveInput, 'media'> & {
  mediaFiles: Record<string, string>;
};

let root: string;
const previousExitCode = process.exitCode;

async function writeArchive(): Promise<string> {
  const { mediaFiles, ...rest } = structuredClone(fixture);
  const files = buildExchangeArchiveFiles(
    {
      ...rest,
      media: Object.entries(mediaFiles).map(([name, file]) => ({
        name,
        bytes: new Uint8Array(fs.readFileSync(new URL(file, fixtureDir))),
      })),
    },
    sha256Hex
  );
  const archivePath = path.join(root, 'archive.zip');
  fs.writeFileSync(archivePath, await zipArchiveFiles(files, rest.createdAt));
  return archivePath;
}

/**
 * An empty Anki. Added notes get one card per archived card, in note order,
 * so moves can be checked by card ID.
 */
function fakeAnki() {
  const added: Array<{ noteId: number; cards: number[] }> = [];
  const cardOrds = new Map<number, number>();
  return {
    added,
    supportedActions: vi.fn(async (actions: string[]) => actions),
    getDeckNames: vi.fn(async () => ['Default']),
    defaultDeckName: vi.fn(async () => 'Default'),
    modelNames: vi.fn(async () => ['Basic']),
    findModelsByName: vi.fn(async () => []),
    retrieveMediaFile: vi.fn(async () => false as const),
    canAddNotes: vi.fn(async (notes: unknown[]) => notes.map(() => true)),
    findCards: vi.fn(async (_query: string): Promise<number[]> => []),
    exportPackage: vi.fn(async (_deck: string, _path: string) => true),
    createModel: vi.fn(async () => ({})),
    createDeck: vi.fn(async () => 1),
    storeMediaFile: vi.fn(async (filename: string) => filename),
    addNote: vi.fn(async (_deck: string, model: string) => {
      const noteId = 9000 + added.length;
      const ords =
        model === 'Cloze' || model === 'Basic (and reversed card)'
          ? [0, 1]
          : [0];
      const cards = ords.map(ord => {
        const cardId = noteId * 10 + ord;
        cardOrds.set(cardId, ord);
        return cardId;
      });
      added.push({ noteId, cards });
      return noteId;
    }),
    notesInfo: vi.fn(async (ids: number[]) =>
      ids.map(id => ({
        noteId: id,
        cards: added.find(n => n.noteId === id)!.cards,
      }))
    ),
    cardsInfo: vi.fn(async (ids: number[]) =>
      ids.map(id => ({ cardId: id, ord: cardOrds.get(id)! }))
    ),
    changeDeck: vi.fn(async () => undefined),
    findNotes: vi.fn(async () => []),
    updateNoteFields: vi.fn(async () => undefined),
    updateNote: vi.fn(async () => undefined),
    addTags: vi.fn(async () => undefined),
  } as unknown as Parameters<typeof runArchiveImport>[2] & {
    added: typeof added;
  } & Record<string, ReturnType<typeof vi.fn>>;
}

const output = () =>
  vi
    .mocked(console.log)
    .mock.calls.map(call => call.join(' '))
    .join('\n');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-archive-test-'));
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

describe('note import of an exchange archive', () => {
  it('previews the plan without writing', async () => {
    const anki = fakeAnki();
    await runArchiveImport(await writeArchive(), { preview: true }, anki);

    expect(process.exitCode).toBeUndefined();
    const text = output();
    expect(text).toContain('ankiniki-exchange v1');
    expect(text).toContain('Models: 3 to create, 0 identical, 0 conflicting');
    expect(text).toContain('Media: 3 to store');
    expect(text).toContain(
      'Notes: 3 to create as new notes, 1 card to move to another deck, 0 blocked'
    );
    expect(text).toContain('Run without --preview to import');
    for (const write of [
      'createModel',
      'createDeck',
      'storeMediaFile',
      'addNote',
      'changeDeck',
    ]) {
      expect(anki[write]).not.toHaveBeenCalled();
    }
  });

  it('sets a failing exit code when the plan has conflicts', async () => {
    const anki = fakeAnki();
    anki.retrieveMediaFile.mockImplementation(async (name: string) =>
      name === 'diagram.svg'
        ? Buffer.from('other').toString('base64')
        : (false as const)
    );
    await runArchiveImport(await writeArchive(), { preview: true }, anki);
    expect(process.exitCode).toBe(1);
    expect(output()).toContain(
      'diagram.svg: a different file with this name exists'
    );
  });

  it('applies the plan without --preview', async () => {
    const anki = fakeAnki();
    await runArchiveImport(await writeArchive(), {}, anki);

    expect(process.exitCode).toBeUndefined();
    expect(anki.createModel).toHaveBeenCalledTimes(3);
    expect(anki.storeMediaFile).toHaveBeenCalledTimes(3);
    expect(anki.addNote).toHaveBeenCalledWith(
      'Programming::Basics',
      'Basic (and reversed card)',
      fixture.notes[0].fields,
      fixture.notes[0].tags
    );
    // The reversed card (ord 1) of the first note moves to its own deck.
    expect(anki.changeDeck).toHaveBeenCalledTimes(1);
    expect(anki.changeDeck).toHaveBeenCalledWith(
      [anki.added[0].cards[1]],
      'Review::Reversed'
    );
    const text = output();
    expect(text).toContain('Added 3 note(s), moved 1 card(s) to their decks');
    expect(text).toContain('Import complete');
  });

  it('writes nothing when the plan has conflicts, and reports a failed write', async () => {
    const archivePath = await writeArchive();
    const conflicted = fakeAnki();
    conflicted.retrieveMediaFile.mockImplementation(async (name: string) =>
      name === 'diagram.svg'
        ? Buffer.from('other').toString('base64')
        : (false as const)
    );
    await runArchiveImport(archivePath, {}, conflicted);
    expect(process.exitCode).toBe(1);
    expect(output()).toContain('Nothing was written');
    expect(conflicted.createModel).not.toHaveBeenCalled();

    process.exitCode = undefined;
    const failing = fakeAnki();
    failing.addNote.mockRejectedValue(new Error('collection is closed'));
    await runArchiveImport(archivePath, {}, failing);
    expect(process.exitCode).toBe(1);
    const errors = vi
      .mocked(console.error)
      .mock.calls.map(call => call.join(' '))
      .join('\n');
    expect(errors).toContain(
      'Import stopped at note 1700000000001: collection is closed'
    );
    expect(errors).toContain('not rolled back');
  });

  describe('--update', () => {
    /** An Anki holding the fixture; the first note has another back. */
    function filledAnki() {
      const anki = fakeAnki();
      const notes = fixture.notes.map((note, i) => ({
        noteId: 100 + i,
        modelName: note.modelName,
        tags: note.tags,
        fields: Object.fromEntries(
          Object.entries(note.fields).map(([name, value], order) => [
            name,
            { value, order },
          ])
        ),
        cards: fixture.cards
          .filter(c => c.noteId === note.noteId)
          .map(c => c.cardId),
        mod: 0,
      }));
      notes[0].fields.Back.value = `${'x'.repeat(200)}old`;
      anki.modelNames.mockResolvedValue(fixture.models.map(m => m.name));
      anki.findModelsByName.mockResolvedValue(
        fixture.models.map((model, id) => ({
          id,
          name: model.name,
          type: model.kind === 'cloze' ? 1 : 0,
          flds: model.fields.map((name, ord) => ({ name, ord })),
          tmpls: model.templates.map((t, ord) => ({
            name: t.name,
            ord,
            qfmt: t.front,
            afmt: t.back,
          })),
          css: model.css,
        }))
      );
      anki.canAddNotes.mockResolvedValue([true, false, false]);
      anki.findNotes.mockResolvedValue(notes.map(n => n.noteId));
      anki.notesInfo.mockImplementation(async (ids: number[]) =>
        structuredClone(notes.filter(n => ids.includes(n.noteId)))
      );
      anki.cardsInfo.mockImplementation(async (ids: number[]) =>
        fixture.cards.filter(c => ids.includes(c.cardId))
      );
      const first = fixture.cards.find(
        c => c.noteId === fixture.notes[0].noteId
      )!;
      anki.findCards.mockImplementation(async (query: string) =>
        query === 'nid:100' ? [first.cardId] : []
      );
      anki.updateNoteFields.mockImplementation(
        async (id: number, fields: Record<string, string>) => {
          for (const [name, value] of Object.entries(fields)) {
            notes.find(n => n.noteId === id)!.fields[name].value = value;
          }
        }
      );
      anki.updateNote.mockImplementation(
        async (edit: { id: number; fields: Record<string, string> }) =>
          anki.updateNoteFields(edit.id, edit.fields)
      );
      return { anki, notes };
    }

    it('shows what changes and writes nothing in a preview', async () => {
      const { anki } = filledAnki();
      const confirm = vi.fn();
      await runArchiveImport(
        await writeArchive(),
        { update: true, preview: true },
        anki,
        confirm
      );
      const text = output();
      expect(text).toContain(
        'Existing notes: 1 to update, 2 unchanged, 0 blocked'
      );
      expect(text).toContain(
        'note 1700000000001 → 100 in Anki (same first field)'
      );
      expect(text).toMatch(/Back:\n\s+- "x+"…\n\s+\+ "<pre>const message/);
      expect(process.exitCode).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
      expect(anki.updateNoteFields).not.toHaveBeenCalled();
    });

    it('asks before changing notes, and --yes skips the question', async () => {
      const { anki } = filledAnki();
      const archivePath = await writeArchive();
      const confirm = vi.fn(async () => false);
      await runArchiveImport(archivePath, { update: true }, anki, confirm);
      expect(confirm).toHaveBeenCalledWith(
        expect.stringContaining('Change 1 existing note?')
      );
      expect(output()).toContain('Cancelled. Nothing was written.');
      expect(anki.updateNoteFields).not.toHaveBeenCalled();

      await runArchiveImport(
        archivePath,
        { update: true, yes: true },
        anki,
        confirm
      );
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(anki.updateNoteFields).toHaveBeenCalledExactlyOnceWith(100, {
        Back: fixture.notes[0].fields.Back,
      });
      expect(anki.addNote).not.toHaveBeenCalled();
      expect(output()).toContain('Updated 1 note(s)');
    });

    it('backs up the decks first, and changes nothing without a backup', async () => {
      const { anki } = filledAnki();
      const archivePath = await writeArchive();
      const backup = path.join(root, 'new', 'backups');
      const run = () =>
        runArchiveImport(
          archivePath,
          { update: true, yes: true, backup },
          anki
        );
      for (const answer of [false, true]) {
        // Refused, then reported without writing a file.
        anki.exportPackage.mockResolvedValueOnce(answer);
        process.exitCode = undefined;
        await run();
        expect(process.exitCode).toBe(1);
        expect(anki.updateNoteFields).not.toHaveBeenCalled();
      }

      process.exitCode = undefined;
      anki.exportPackage.mockImplementation(async (_deck, file) => {
        fs.writeFileSync(file, 'apkg');
        return true;
      });
      await run();
      expect(process.exitCode).toBeUndefined();
      expect(anki.findCards).toHaveBeenCalledWith('nid:100');
      const [file] = fs.readdirSync(backup);
      expect(file).toMatch(/^Programming__Basics-\d{4}-\d\d-\d\d_\d{6}\.apkg$/);
      expect(anki.exportPackage).toHaveBeenLastCalledWith(
        'Programming::Basics',
        path.join(backup, file),
        true
      );
      expect(anki.updateNoteFields).toHaveBeenCalledTimes(1);
      expect(anki.exportPackage.mock.invocationCallOrder.at(-1)).toBeLessThan(
        anki.updateNoteFields.mock.invocationCallOrder[0]
      );
    });

    it('records what it replaces, and note undo puts it back', async () => {
      const { anki, notes } = filledAnki();
      const old = structuredClone(notes);
      const file = await writeArchive();
      const update = { update: true, overwriteNewer: true, yes: true };

      // A file where the folder should be: nothing may be written.
      fs.writeFileSync(path.join(root, 'updates'), '');
      await runArchiveImport(file, update, anki);
      expect(process.exitCode).toBe(1);
      expect(notes).toEqual(old);
      fs.rmSync(path.join(root, 'updates'));
      process.exitCode = undefined;

      await runArchiveImport(file, update, anki);
      expect(notes).not.toEqual(old);
      const [{ id }] = listUpdateRecords().records;
      expect(output()).toContain(`note undo ${id}`);

      const confirm = vi.fn(async () => false);
      await runUndo(undefined, {}, anki, confirm);
      expect(confirm).toHaveBeenCalledWith('Change 1 note back?');
      await runUndo(undefined, { preview: true }, anki, confirm);
      expect(notes).not.toEqual(old);

      await runUndo(id, { yes: true }, anki);
      expect(notes).toEqual(old);
      await runUndo(undefined, { list: true }, anki);
      expect(output()).toContain('1 note from archive.zip, undone');
      await expect(runUndo(undefined, {}, anki)).rejects.toThrow(
        'no update is left'
      );
      await expect(runUndo('../x', {}, anki)).rejects.toThrow('no update "');
      expect(process.exitCode).toBeUndefined();
    });

    it('leaves later edits alone when undoing', async () => {
      const { anki, notes } = filledAnki();
      await runArchiveImport(
        await writeArchive(),
        { update: true, overwriteNewer: true, yes: true },
        anki
      );
      notes[0].fields.Back.value = 'edited later';
      await runUndo(undefined, { yes: true }, anki);
      expect(notes[0].fields.Back.value).toBe('edited later');
      expect(output()).toContain('edited in Anki after the update (Back)');
      expect(listUpdateRecords().records[0].record.undoneAt).toBeUndefined();

      fs.writeFileSync(path.join(root, 'updates', 'broken.json'), '{');
      await runUndo(undefined, { list: true }, anki);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('broken.json')
      );
    });

    it('stops for later edits unless --overwrite-newer is given', async () => {
      const { anki, notes } = filledAnki();
      notes[0].mod = 4102444800;
      const archivePath = await writeArchive();
      await runArchiveImport(archivePath, { update: true, yes: true }, anki);
      expect(process.exitCode).toBe(1);
      expect(output()).toContain(
        'edited in Anki after the archive was created'
      );
      expect(anki.updateNoteFields).not.toHaveBeenCalled();

      process.exitCode = undefined;
      await runArchiveImport(
        archivePath,
        { update: true, yes: true, overwriteNewer: true },
        anki
      );
      expect(process.exitCode).toBeUndefined();
      expect(anki.updateNoteFields).toHaveBeenCalledTimes(1);
    });
  });

  it('rejects deck/tag overrides before reading Anki', async () => {
    const anki = fakeAnki();
    const archivePath = await writeArchive();
    await runArchiveImport(
      archivePath,
      { preview: true, deckName: 'Elsewhere' },
      anki
    );
    expect(process.exitCode).toBe(1);
    expect(anki.supportedActions).not.toHaveBeenCalled();
  });

  it('ignores folder entries but rejects a tampered archive', async () => {
    const archivePath = await writeArchive();
    const zip = await JSZip.loadAsync(fs.readFileSync(archivePath));
    zip.folder('media');
    fs.writeFileSync(
      archivePath,
      await zip.generateAsync({ type: 'nodebuffer' })
    );
    await expect(readExchangeArchiveZip(archivePath)).resolves.toBeTruthy();

    zip.file('notes.json', '[]');
    fs.writeFileSync(
      archivePath,
      await zip.generateAsync({ type: 'nodebuffer' })
    );
    await expect(readExchangeArchiveZip(archivePath)).rejects.toThrow(
      /notes\.json/
    );
  });

  it('rejects files that are not zips', async () => {
    const notZip = path.join(root, 'cards.zip');
    fs.writeFileSync(notZip, 'plain text');
    await expect(readExchangeArchiveZip(notZip)).rejects.toThrow(
      /Not a readable zip file/
    );
  });
});
