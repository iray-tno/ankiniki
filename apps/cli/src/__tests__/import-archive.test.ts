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

function fakeAnki() {
  return {
    supportedActions: vi.fn(async (actions: string[]) => actions),
    getDeckNames: vi.fn(async () => ['Default']),
    modelNames: vi.fn(async () => ['Basic']),
    findModelsByName: vi.fn(async () => []),
    retrieveMediaFile: vi.fn(async () => false as const),
    canAddNotes: vi.fn(async (notes: unknown[]) => notes.map(() => true)),
  };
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
    expect(text).toContain('Applying archive imports is not available yet');
    // The fake exposes only read actions, so nothing could have been written.
    expect(Object.keys(anki)).not.toContain('addNote');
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

  it('refuses to apply, and rejects deck/tag overrides', async () => {
    const anki = fakeAnki();
    const archivePath = await writeArchive();
    await runArchiveImport(archivePath, {}, anki);
    expect(process.exitCode).toBe(1);
    expect(vi.mocked(console.error).mock.calls[0][0]).toContain(
      'not available yet'
    );

    process.exitCode = undefined;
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
