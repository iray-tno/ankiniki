import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { checkMedia, deleteUnusedMedia } from '../media-check';

const folder = path.join(__dirname, '../../../../docs/examples/media-check');
const read = (file: string) =>
  JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'));
const input = read('input.json') as {
  files: string[];
  css: string;
  front: string;
  notes: [string, string][];
};
const byAnki = read('anki.json') as { unused: string[]; missing: string[] };

function anki({
  files = input.files,
  css = input.css,
  front = input.front,
  notes = input.notes,
}: Partial<typeof input> = {}) {
  const state = { files: [...files], notes: [...notes] };
  return {
    state,
    mediaFileNames: vi.fn(async () => [...state.files]),
    findNotes: vi.fn(async () => state.notes.map((_, i) => i + 1)),
    notesInfo: vi.fn(async (ids: number[]) =>
      ids.map(id => ({
        noteId: id,
        modelName: 'Basic',
        tags: [],
        cards: [],
        fields: {
          Front: { value: state.notes[id - 1][0], order: 0 },
          Back: { value: state.notes[id - 1][1], order: 1 },
        },
      }))
    ),
    modelNames: vi.fn(async () => ['Basic']),
    findModelsByName: vi.fn(async () => [
      {
        id: 1,
        name: 'Basic',
        type: 0,
        flds: [],
        tmpls: [{ name: 'Card 1', ord: 0, qfmt: front, afmt: '{{Back}}' }],
        css,
      },
    ]),
    deleteMediaFile: vi.fn(async (file: string) => {
      state.files = state.files.filter(name => name !== file);
    }),
  };
}

const LESSON = `ankiniki-${'a'.repeat(64)}.mp3`;
const unusedWith = async (text: string, file = LESSON) =>
  (
    await checkMedia(anki({ files: [file], notes: [[text, '']], css: '' }), {
      all: true,
    })
  ).unused;

describe('checking media', () => {
  // anki.json is what Anki 26.11 itself said about the same collection.
  it('calls no file unused that Anki would keep', async () => {
    const { unused, missing, total } = await checkMedia(anki(), { all: true });
    expect(total).toBe(input.files.length);
    expect(unused).toEqual([
      'ankiniki-unused.mp3',
      'unused space.png',
      'unused.mp3',
    ]);
    unused.forEach(file => expect(byAnki.unused).toContain(file));
    expect(missing).toEqual(['missing too.png', 'missing.mp3']);
  });

  it('looks only at files of lessons unless asked', async () => {
    expect((await checkMedia(anki())).unused).toEqual(['ankiniki-unused.mp3']);
  });

  it.each([
    ['a sound', `[sound:${LESSON}]`],
    ['an encoded name', `<img src="${LESSON.replace('-', '%2D')}">`],
    ['a numeric entity', `[sound:${LESSON.replace('-', '&#45;')}]`],
    ['a script', `<script>play('${LESSON}')</script>`],
    ['text around it', `「${LESSON}」を聞く`],
    ['a broken tag', `[sound:${LESSON}`],
    ['other case', `[sound:${LESSON.toUpperCase()}]`],
  ])('keeps a file named in %s', async (_, text) => {
    expect(await unusedWith(text)).toEqual([]);
  });

  it('keeps a file whose name is all a field holds', async () => {
    expect(await unusedWith('<b>my cat</b>.png', 'my cat.png')).toEqual([]);
  });

  it('leaves files alone that Anki manages or would delete by another name', async () => {
    for (const file of [
      '_font.ttf',
      `latex-${'0'.repeat(40)}.png`,
      'a:b.mp3',
      'が.mp3'.normalize('NFD'),
    ]) {
      expect(await unusedWith('nothing', file)).toEqual([]);
    }
  });

  it('names note types that put file names together', async () => {
    const check = (front: string) => checkMedia(anki({ front }));
    expect((await check('<img src="{{Word}}.png">')).composing).toEqual([
      'Basic',
    ]);
    expect((await check('[sound:{{Audio}}]')).composing).toEqual([]);
  });

  it('stops when it cannot see every note', async () => {
    const partial = anki();
    partial.notesInfo.mockImplementation(async () => [{} as never]);
    await expect(checkMedia(partial)).rejects.toThrow('every note');
    await expect(checkMedia(anki({ notes: [] }))).rejects.toThrow('no notes');
  });

  it('asks for many notes in parts', async () => {
    const target = anki({ notes: Array(1201).fill(['', '']) });
    await checkMedia(target);
    expect(target.notesInfo).toHaveBeenCalledTimes(3);
  });
});

describe('removing unused media', () => {
  it('keeps what a note uses by now and what was not asked for', async () => {
    const target = anki({
      files: ['ankiniki-1.mp3', 'ankiniki-2.mp3', 'ankiniki-3.mp3', 'x.mp3'],
    });
    target.state.notes.push(['[sound:ankiniki-2.mp3]', '']);
    expect(
      await deleteUnusedMedia(
        ['ankiniki-1.mp3', 'ankiniki-2.mp3', 'x.mp3'],
        target
      )
    ).toEqual({
      deleted: ['ankiniki-1.mp3'],
      kept: ['ankiniki-2.mp3', 'x.mp3'],
    });
    expect(target.state.files).toContain('ankiniki-3.mp3');
  });
});
