import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runMediaCheck,
  runMediaClean,
  type MediaTarget,
} from '../commands/media';

let folder: string;
let out: string[];
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-media-'));
  for (const file of ['ankiniki-old.mp3', 'ankiniki-new.mp3', 'other.mp3']) {
    fs.writeFileSync(path.join(folder, file), Buffer.alloc(2048));
  }
  out = [];
  vi.spyOn(console, 'log').mockImplementation(line => {
    out.push(String(line));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(folder, { recursive: true, force: true });
});

const target = (): MediaTarget => ({
  mediaFileNames: async () => fs.readdirSync(folder),
  mediaFolder: async () => folder,
  deleteMediaFile: async file => fs.rmSync(path.join(folder, file)),
  findNotes: async () => [1],
  notesInfo: async () => [
    {
      noteId: 1,
      modelName: 'Basic',
      tags: [],
      cards: [1],
      fields: { Front: { value: '[sound:ankiniki-new.mp3]', order: 0 } },
    },
  ],
  modelNames: async () => [],
  findModelsByName: async () => [],
});

describe('media check', () => {
  it('lists unused files with their size and changes nothing', async () => {
    await runMediaCheck({}, target());
    expect(out.join('\n')).toContain('1 of 3 files, 2.0 KB');
    expect(out).toContain('    ankiniki-old.mp3');
    expect(fs.readdirSync(folder)).toHaveLength(3);
  });

  it('writes JSON, also when the folder is on another computer', async () => {
    await runMediaCheck(
      { json: true, all: true },
      { ...target(), mediaFolder: async () => path.join(folder, 'missing') }
    );
    expect(JSON.parse(out.join('\n'))).toMatchObject({
      total: 3,
      unused: ['ankiniki-old.mp3', 'other.mp3'],
      unusedBytes: null,
    });
  });
});

describe('media clean', () => {
  it('removes nothing unless confirmed', async () => {
    const confirm = vi.fn(async () => false);
    await runMediaClean({}, target(), confirm);
    expect(confirm).toHaveBeenCalledOnce();
    expect(fs.readdirSync(folder)).toHaveLength(3);
  });

  it('removes only what it listed', async () => {
    const confirm = vi.fn(async () => true);
    await runMediaClean({ yes: true }, target(), confirm);
    expect(confirm).not.toHaveBeenCalled();
    expect(fs.readdirSync(folder)).toEqual(['ankiniki-new.mp3', 'other.mp3']);
  });

  it('does not ask when there is nothing to remove', async () => {
    fs.rmSync(path.join(folder, 'ankiniki-old.mp3'));
    const confirm = vi.fn(async () => true);
    await runMediaClean({}, target(), confirm);
    expect(confirm).not.toHaveBeenCalled();
  });
});
