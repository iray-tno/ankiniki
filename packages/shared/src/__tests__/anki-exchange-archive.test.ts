import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EXCHANGE_ARCHIVE_FILES,
  ExchangeArchiveError,
  buildExchangeArchiveFiles,
  collectArchiveMediaReferences,
  extractFieldMediaReferences,
  extractModelMediaReferences,
  readExchangeArchiveFiles,
  type ExchangeArchiveInput,
  type ExchangeModel,
} from '../anki-exchange-archive';

const sha256 = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

const fixtureDir = new URL(
  '../../../../docs/examples/exchange/basic-archive/',
  import.meta.url
);
const fixture = JSON.parse(
  readFileSync(new URL('input.json', fixtureDir), 'utf8')
) as Omit<ExchangeArchiveInput, 'media'> & {
  mediaFiles: Record<string, string>;
};

function fixtureInput(): ExchangeArchiveInput {
  const { mediaFiles, ...rest } = structuredClone(fixture);
  return {
    ...rest,
    media: Object.entries(mediaFiles).map(([name, path]) => ({
      name,
      bytes: new Uint8Array(readFileSync(new URL(path, fixtureDir))),
    })),
  };
}

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

function expectArchiveError(fn: () => unknown, pattern: RegExp) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ExchangeArchiveError);
    expect((error as Error).message).toMatch(pattern);
    return;
  }
  throw new Error('Expected an ExchangeArchiveError');
}

describe('exchange archive media references', () => {
  it('finds sound tags and media attributes, decoding entities and URLs', () => {
    expect(
      extractFieldMediaReferences(
        '[sound:a b.mp3] <img alt="x" src="pic%20one.png"> ' +
          "<img src='q&amp;a.jpg'> <audio src=clip.ogg> " +
          '<img src="https://example.com/x.png"> <img src="data:image/png;base64,AA">'
      )
    ).toEqual(['a b.mp3', 'clip.ogg', 'pic one.png', 'q&a.jpg']);
  });

  it('finds CSS urls and quoted underscore files in models', () => {
    const model: ExchangeModel = {
      name: 'M',
      kind: 'standard',
      fields: ['F'],
      templates: [
        {
          name: 'Card 1',
          front: '<script src="_helper.js"></script>{{F}}',
          back: '<img src="_logo.png">',
        },
      ],
      css: '@import url("_base.css"); .card { background: url(_bg.jpg); }',
    };
    expect(extractModelMediaReferences(model)).toEqual([
      '_base.css',
      '_bg.jpg',
      '_helper.js',
      '_logo.png',
    ]);
  });

  it('collects references only from models the notes use', () => {
    const input = fixtureInput();
    expect(collectArchiveMediaReferences(input.models, input.notes)).toEqual([
      '_code.css',
      'cue.wav',
      'diagram.svg',
    ]);
  });
});

describe('exchange archive round trip', () => {
  it('writes deterministic files and reads back the same content', () => {
    const files = buildExchangeArchiveFiles(fixtureInput(), sha256);
    const again = buildExchangeArchiveFiles(fixtureInput(), sha256);
    expect([...files.keys()]).toEqual([...again.keys()]);
    for (const [path, bytes] of files) {
      expect(sha256(again.get(path)!)).toBe(sha256(bytes));
    }

    const archive = readExchangeArchiveFiles(files, sha256);
    const input = fixtureInput();
    expect(archive.manifest.counts).toEqual({
      models: 3,
      notes: 3,
      cards: 5,
      media: 3,
    });
    expect(archive.manifest.guarantees.scheduling).toBe(false);
    expect(archive.manifest.guarantees.consistentSnapshot).toBe(false);
    expect(archive.notes).toEqual(input.notes);
    expect(archive.cards).toEqual(input.cards);
    expect(archive.models.map(m => m.name)).toEqual([
      'Basic (and reversed card)',
      'Cloze',
      '日本語ノート',
    ]);
    for (const entry of archive.media) {
      const original = input.media.find(m => m.name === entry.name)!;
      expect(archive.mediaBytes.get(entry.path)).toEqual(original.bytes);
    }
  });

  it('keeps raw field values, whitespace and per-card decks', () => {
    const archive = readExchangeArchiveFiles(
      buildExchangeArchiveFiles(fixtureInput(), sha256),
      sha256
    );
    expect(archive.notes[0].fields.Front).toBe(
      '  <p>What does &lt;T&gt; mean?</p>\n'
    );
    expect(
      archive.cards
        .filter(card => card.noteId === 1700000000001)
        .map(card => card.deckName)
    ).toEqual(['Programming::Basics', 'Review::Reversed']);
  });

  it('stores media by content hash, never by original name', () => {
    const files = buildExchangeArchiveFiles(fixtureInput(), sha256);
    const mediaPaths = [...files.keys()].filter(p => p.startsWith('media/'));
    expect(mediaPaths).toHaveLength(3);
    mediaPaths.forEach(path => expect(path).toMatch(/^media\/[a-f0-9]{64}$/));
  });
});

/**
 * The committed files are the contract shared with crates/ankiniki-core, which
 * must build the same bytes. After an intended format change, rewrite them with
 * UPDATE_EXCHANGE_EXPECTED=1.
 */
describe('exchange archive expected files', () => {
  it.each(['basic-archive', 'interop-edge-cases'])(
    'builds %s byte for byte and reads it back',
    name => {
      const dir = new URL(`../${name}/`, fixtureDir);
      const { mediaFiles, ...rest } = JSON.parse(
        readFileSync(new URL('input.json', dir), 'utf8')
      ) as typeof fixture;
      const files = buildExchangeArchiveFiles(
        {
          ...rest,
          media: Object.entries(mediaFiles).map(([mediaName, path]) => ({
            name: mediaName,
            bytes: new Uint8Array(readFileSync(new URL(path, dir))),
          })),
        },
        sha256
      );
      const expectedDir = new URL('expected/', dir);
      if (process.env.UPDATE_EXCHANGE_EXPECTED) {
        rmSync(expectedDir, { recursive: true, force: true });
        mkdirSync(new URL('media/', expectedDir), { recursive: true });
        files.forEach((bytes, path) =>
          writeFileSync(new URL(path, expectedDir), bytes)
        );
      }

      const expectedPaths = ['', 'media/'].flatMap(prefix =>
        readdirSync(new URL(prefix, expectedDir), { withFileTypes: true })
          .filter(entry => entry.isFile())
          .map(entry => prefix + entry.name)
      );
      expect([...files.keys()].sort()).toEqual(expectedPaths.sort());
      const expected = new Map(
        expectedPaths.map(path => [
          path,
          new Uint8Array(readFileSync(new URL(path, expectedDir))),
        ])
      );
      for (const [path, bytes] of files) {
        expect(text(bytes), path).toBe(text(expected.get(path)));
        expect(sha256(bytes), path).toBe(sha256(expected.get(path)!));
      }
      expect(readExchangeArchiveFiles(expected, sha256).notes).toHaveLength(
        rest.notes.length
      );
    }
  );
});

describe('exchange archive writing errors', () => {
  it('lists every inconsistency instead of writing a partial archive', () => {
    const input = fixtureInput();
    input.media = input.media.filter(m => m.name !== 'cue.wav');
    input.notes[0].fields = { Front: 'only front' };
    input.cards.push({
      cardId: 1700000001009,
      noteId: 1700000000001,
      ord: 5,
      deckName: 'X',
    });
    expectArchiveError(
      () => buildExchangeArchiveFiles(input, sha256),
      /missing: Back[\s\S]*has 2[\s\S]*"cue.wav" is not included/
    );
  });

  it('rejects unsafe media names and unknown keys', () => {
    const input = fixtureInput();
    input.media[0] = { name: '../escape.css', bytes: new Uint8Array() };
    expectArchiveError(
      () => buildExchangeArchiveFiles(input, sha256),
      /one path segment/
    );
    const extra = fixtureInput();
    (extra.notes[0] as Record<string, unknown>).due = 3;
    expectArchiveError(
      () => buildExchangeArchiveFiles(extra, sha256),
      /Unrecognized key/i
    );
  });

  it('rejects notes without cards and unused models or media', () => {
    const input = fixtureInput();
    input.cards = input.cards.filter(card => card.noteId !== 1700000000003);
    input.media.push({ name: 'unused.txt', bytes: new Uint8Array([1]) });
    expectArchiveError(
      () => buildExchangeArchiveFiles(input, sha256),
      /Note 1700000000003 has no cards[\s\S]*"unused.txt" is not referenced/
    );
  });
});

describe('exchange archive reading errors', () => {
  const build = () => buildExchangeArchiveFiles(fixtureInput(), sha256);
  const withManifest = (
    files: Map<string, Uint8Array>,
    edit: (manifest: Record<string, unknown>) => void
  ) => {
    const manifest = JSON.parse(
      text(files.get(EXCHANGE_ARCHIVE_FILES.manifest))
    );
    edit(manifest);
    files.set(
      EXCHANGE_ARCHIVE_FILES.manifest,
      new TextEncoder().encode(JSON.stringify(manifest))
    );
    return files;
  };

  it('rejects other formats and unsupported versions before anything else', () => {
    expectArchiveError(
      () =>
        readExchangeArchiveFiles(
          withManifest(build(), m => (m.format = 'other')),
          sha256
        ),
      /Not an ankiniki-exchange archive/
    );
    expectArchiveError(
      () =>
        readExchangeArchiveFiles(
          withManifest(build(), m => (m.formatVersion = 2)),
          sha256
        ),
      /Unsupported ankiniki-exchange version 2/
    );
  });

  it('rejects unknown manifest keys and changed guarantees', () => {
    expectArchiveError(
      () =>
        readExchangeArchiveFiles(
          withManifest(build(), m => (m.scheduling = [])),
          sha256
        ),
      /Invalid archive manifest/
    );
    expectArchiveError(
      () =>
        readExchangeArchiveFiles(
          withManifest(build(), m => {
            (m.guarantees as Record<string, boolean>).scheduling = true;
          }),
          sha256
        ),
      /guarantees\.scheduling/
    );
  });

  it('detects modified, missing and unlisted files', () => {
    const files = build();
    const notes = JSON.parse(text(files.get(EXCHANGE_ARCHIVE_FILES.notes)));
    notes[0].fields.Front = 'changed';
    files.set(
      EXCHANGE_ARCHIVE_FILES.notes,
      new TextEncoder().encode(JSON.stringify(notes, null, 2))
    );
    const mediaPath = [...files.keys()].find(p => p.startsWith('media/'))!;
    files.delete(mediaPath);
    files.set('extra.txt', new Uint8Array([1]));
    expectArchiveError(
      () => readExchangeArchiveFiles(files, sha256),
      /notes\.json[\s\S]*is listed but missing[\s\S]*extra\.txt is not listed/
    );
  });

  it('requires the manifest', () => {
    const files = build();
    files.delete(EXCHANGE_ARCHIVE_FILES.manifest);
    expectArchiveError(
      () => readExchangeArchiveFiles(files, sha256),
      /missing manifest\.json/
    );
  });
});
