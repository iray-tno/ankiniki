import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildExchangeArchiveFiles,
  readExchangeArchiveFiles,
} from '../anki-exchange-archive';
import { contentArchiveInput } from '../content-archive';
import {
  AnyContentPackageSchema,
  type AnyContentPackage,
} from '../content-package';
import { exchange, sha256 } from './fake-anki';

const examples = new URL('../content/', exchange);

function lesson(name: string): AnyContentPackage {
  const file = new URL(`${name}/content.json`, examples);
  return AnyContentPackageSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
}

const archive = (content: AnyContentPackage, folder = 'speaking') =>
  contentArchiveInput(content, {
    deck: 'English::Speaking',
    createdAt: '2026-12-24T12:00:00Z',
    generator: { name: 'ankiniki-fixture', version: '1' },
    readAsset: asset =>
      new Uint8Array(
        readFileSync(new URL(`${folder}/${asset.path}`, examples))
      ),
    sha256,
  });

describe('lessons as exchange archives', () => {
  /**
   * The Rust core reads the same files. After an intended change, rewrite them
   * with UPDATE_EXCHANGE_EXPECTED=1.
   */
  it('builds the shared fixture byte for byte', () => {
    const files = buildExchangeArchiveFiles(
      archive(lesson('speaking')),
      sha256
    );
    const dir = new URL('lesson-archive/expected/', exchange);
    if (process.env.UPDATE_EXCHANGE_EXPECTED) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      files.forEach((bytes, path) => writeFileSync(new URL(path, dir), bytes));
    }
    expect([...files.keys()].sort()).toEqual(readdirSync(dir).sort());
    for (const [path, bytes] of files) {
      expect(new TextDecoder().decode(bytes), path).toBe(
        readFileSync(new URL(path, dir), 'utf8')
      );
    }
  });

  it('recognizes the sentences of a lesson that grew or changed', () => {
    const before = archive(lesson('speaking'));
    const grown = lesson('speaking') as Extract<
      AnyContentPackage,
      { formatVersion: 2 }
    >;
    grown.revision = 2;
    const [first] = grown.items;
    grown.items.unshift({ ...structuredClone(first), itemId: 'new-sentence' });
    first.answer.text = 'Give me a second to think.';
    const after = archive(grown);
    const ids = (input: typeof before) => input.notes.map(note => note.noteId);
    expect(ids(after).slice(1)).toEqual(ids(before));
    expect(after.cards.slice(1)).toEqual(before.cards);
    expect(after.notes[1].fields).not.toEqual(before.notes[0].fields);
    expect(after.notes.slice(2)).toEqual(before.notes.slice(1));
  });

  it('takes along the audio that a lesson plays', () => {
    const input = archive(lesson('basic-practice'), 'basic-practice');
    const files = buildExchangeArchiveFiles(input, sha256);
    const read = readExchangeArchiveFiles(files, sha256);
    expect(read.notes).toHaveLength(4);
    expect(read.media.map(media => media.name)).toEqual([input.media[0].name]);
    expect(read.manifest.source).toEqual({
      kind: 'lesson',
      packageId: 'ankiniki.example.basic-practice',
      revision: 1,
      decks: ['English::Speaking'],
    });
  });
});
