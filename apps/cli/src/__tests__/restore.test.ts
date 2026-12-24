import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import type { NoteInfo } from '@ankiniki/shared';
import { readPackageNotes, runRestore } from '../commands/restore';

// Written by Anki's own engine.
const backup = fileURLToPath(
  new URL(
    '../../../../docs/examples/exchange/packages/backup.apkg',
    import.meta.url
  )
);
let folder: string;
const IDS = [1700000000001, 1700000000002, 1700000000003];
const MOD = 1700000100;
const previousExitCode = process.exitCode;

function anki(mods: Record<number, number>) {
  return {
    mods,
    notesInfo: vi.fn(async (ids: number[]) =>
      ids.map(noteId =>
        noteId in mods
          ? ({ noteId, fields: {}, mod: mods[noteId] } as NoteInfo)
          : ({} as NoteInfo)
      )
    ),
    importPackage: vi.fn(async (_file: string) => {
      IDS.forEach(id => (mods[id] ??= MOD));
      return true;
    }),
    importFileInAnki: vi.fn(async (_file: string) => undefined),
  };
}

const output = () =>
  vi
    .mocked(console.log)
    .mock.calls.map(call => call.join(' '))
    .join('\n');

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-restore-test-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(folder, { recursive: true, force: true });
  process.exitCode = previousExitCode;
});

describe('restore', () => {
  it('reads packages written by Anki', async () => {
    expect(await readPackageNotes(backup)).toEqual(
      IDS.map(id => ({ id, mod: MOD }))
    );
    const newer = path.join(folder, 'newer.apkg');
    const zip = new JSZip().file('collection.anki21b', 'zstd');
    zip.file('collection.anki2', 'stand-in');
    fs.writeFileSync(newer, await zip.generateAsync({ type: 'nodebuffer' }));
    await expect(readPackageNotes(newer)).rejects.toThrow('--open-in-anki');
    await expect(
      readPackageNotes(fileURLToPath(import.meta.url))
    ).rejects.toThrow('not a readable package');
  });

  it('shows what comes back, asks, and imports', async () => {
    const target = anki({ [IDS[1]]: MOD - 1, [IDS[2]]: MOD + 1 });
    const confirm = vi.fn(async () => false);
    await runRestore(backup, { preview: true }, target, confirm);
    await runRestore(backup, {}, target, confirm);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(target.importPackage).not.toHaveBeenCalled();
    expect(output()).toContain('1 note(s) are not in Anki');
    expect(output()).toContain('1 note(s) are older in Anki');
    expect(output()).toContain('1 note(s) stay as they are');

    await runRestore(backup, { yes: true }, target);
    expect(target.importPackage).toHaveBeenCalledWith(path.resolve(backup));
    expect(output()).toContain('1 note(s) came back');
    expect(process.exitCode).toBeUndefined();
  });

  it('does nothing when every note is still there', async () => {
    const target = anki(Object.fromEntries(IDS.map(id => [id, MOD])));
    await runRestore(backup, { yes: true }, target);
    expect(output()).toContain('Nothing to restore');
    expect(target.importPackage).not.toHaveBeenCalled();
  });

  it('fails when notes do not come back, and can hand over to Anki', async () => {
    const target = anki({});
    target.importPackage.mockResolvedValue(true);
    await runRestore(backup, { yes: true }, target);
    expect(process.exitCode).toBe(1);

    await runRestore(backup, { openInAnki: true }, target);
    expect(target.importFileInAnki).toHaveBeenCalledWith(path.resolve(backup));
    await expect(runRestore('nowhere.apkg', {}, target)).rejects.toThrow(
      'there is no file'
    );
  });
});
