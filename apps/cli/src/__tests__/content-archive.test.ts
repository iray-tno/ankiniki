import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportContentApkg } from '../content-apkg';
import { exportContentArchive } from '../content-archive';
import { createContentCommand } from '../commands/content';
import { readExchangeArchiveZip } from '../commands/import';

const speaking = fileURLToPath(
  new URL('../../../../docs/examples/content/speaking/', import.meta.url)
);
const source = path.join(speaking, 'lesson.md');
const modifiedAt = '2026-12-24T12:00:00Z';
let root: string;
const previousExitCode = process.exitCode;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-lesson-test-'));
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('lesson archive', () => {
  it('goes from the Markdown to an archive in one step', async () => {
    const output = path.join(root, 'speaking.zip');
    const before = Date.now();
    const summary = await exportContentArchive(source, output, {
      deck: 'English::Speaking',
    });
    expect(summary).toMatchObject({ noteCount: 3, mediaCount: 0 });
    const { manifest, notes, cards } = await readExchangeArchiveZip(output);
    expect(notes).toHaveLength(3);
    expect(cards.map(card => card.deckName)).toEqual(
      Array(3).fill('English::Speaking')
    );
    // Later changes have to look newer.
    expect(Date.parse(manifest.createdAt)).toBeGreaterThanOrEqual(before);
    expect(fs.readdirSync(root)).toEqual(['speaking.zip']);
  });

  it('takes the Markdown and the compiled lesson for the same', async () => {
    const outputs = ['a.apkg', 'b.apkg', 'a.zip', 'b.zip'].map(name =>
      path.join(root, name)
    );
    const compiled = path.join(speaking, 'content.json');
    await exportContentApkg(source, outputs[0], { modifiedAt });
    await exportContentApkg(compiled, outputs[1], { modifiedAt });
    await exportContentArchive(source, outputs[2], { modifiedAt });
    await exportContentArchive(compiled, outputs[3], { modifiedAt });
    const [a, b, c, d] = outputs.map(file => fs.readFileSync(file));
    expect(a.equals(b)).toBe(true);
    expect(c.equals(d)).toBe(true);
  });

  it('refuses what would lose something', async () => {
    const lesson = path.join(root, 'lesson.md');
    fs.copyFileSync(source, lesson);
    const output = path.join(root, 'speaking.zip');
    await exportContentArchive(lesson, output);
    const written = fs.readFileSync(output);
    await expect(exportContentArchive(lesson, output)).rejects.toThrow(
      'already exists'
    );
    await expect(
      exportContentArchive(lesson, lesson, { force: true })
    ).rejects.toThrow('ending in .zip');
    await expect(
      exportContentArchive(lesson, output, {
        force: true,
        modifiedAt: '2999-01-01T00:00:00Z',
      })
    ).rejects.toThrow('non-future');
    await expect(
      exportContentArchive(lesson, output, { force: true, deck: 'A::' })
    ).rejects.toThrow('Deck name');
    expect(fs.readFileSync(output).equals(written)).toBe(true);
  });

  it('chooses the format by the name of the output', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const run = (...args: string[]) =>
      createContentCommand().parseAsync(['export', source, ...args, '--json'], {
        from: 'user',
      });
    await run(path.join(root, 'speaking.zip'));
    expect(process.exitCode).toBeUndefined();
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
      noteCount: 3,
      deck: 'Ankiniki::ankiniki.example.speaking',
    });
    // A package has a fixed time, so that building it again changes nothing.
    await run(path.join(root, 'speaking.apkg'));
    expect(process.exitCode).toBe(1);
    expect(error.mock.calls[0][0]).toContain('--modified-at');
    expect(fs.readdirSync(root)).toEqual(['speaking.zip']);
  });
});
