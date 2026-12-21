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
    modelNames: vi.fn(async () => ['Basic']),
    findModelsByName: vi.fn(async () => []),
    retrieveMediaFile: vi.fn(async () => false as const),
    canAddNotes: vi.fn(async (notes: unknown[]) => notes.map(() => true)),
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
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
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
