import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import JSZip from 'jszip';
import {
  processJsonCards,
  JsonImportOptionsSchema,
  readExchangeArchiveFiles,
} from '@ankiniki/shared';
import { createExportCommand, sha256Hex } from '../commands/export';

// ── Fixtures ───────────────────────────────────────────────────────────────

const NOTES = [
  {
    noteId: 101,
    modelName: 'Basic',
    tags: ['ts', 'beginner'],
    fields: {
      Front: { value: 'What is TypeScript?', order: 0 },
      Back: { value: 'A typed superset of JavaScript', order: 1 },
    },
    cards: [1001],
  },
  {
    noteId: 102,
    modelName: 'Basic',
    tags: [],
    fields: {
      Front: { value: 'What is a union type?', order: 0 },
      Back: { value: 'A | B', order: 1 },
    },
    cards: [1002],
  },
];

// ── fs mock ────────────────────────────────────────────────────────────────

const mockExistsSync = vi.fn().mockReturnValue(true);
const mockWriteFileSync = vi.fn();
const mockStatSync = vi.fn().mockReturnValue({ size: 2048 });

vi.mock('fs', () => {
  const fsMock = {
    existsSync: (...args: unknown[]) => mockExistsSync(...args),
    writeFileSync: (...args: unknown[]) => mockWriteFileSync(...args),
    statSync: (...args: unknown[]) => mockStatSync(...args),
  };
  return { default: fsMock, ...fsMock };
});

// ── path mock (keep dirname real) ──────────────────────────────────────────
// path is not mocked — we let it run naturally

// ── Client mock ────────────────────────────────────────────────────────────

const mockClient = {
  ping: vi.fn().mockResolvedValue(true),
  getDeckNames: vi.fn().mockResolvedValue(['TypeScript', 'Japanese']),
  exportPackage: vi.fn().mockResolvedValue(true),
  findNotes: vi.fn().mockResolvedValue([101, 102]),
  notesInfo: vi.fn().mockResolvedValue(NOTES),
  version: vi.fn().mockResolvedValue(6),
  supportedActions: vi.fn(async (actions: string[]) => actions),
  findCards: vi.fn().mockResolvedValue([1001, 1002]),
  cardsInfo: vi.fn(async (ids: number[]) =>
    ids.map(id => ({
      cardId: id,
      note: id - 900,
      ord: 0,
      deckName: 'TypeScript',
    }))
  ),
  findModelsByName: vi.fn().mockResolvedValue([
    {
      id: 1,
      name: 'Basic',
      type: 0,
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'Back', ord: 1 },
      ],
      tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' }],
      css: '.card {}',
    },
  ]),
  retrieveMediaFile: vi.fn().mockResolvedValue(false),
};

vi.mock('../anki-client', () => ({
  AnkiClient: class {
    constructor() {
      return mockClient;
    }
  },
}));

vi.mock('ora', () => ({
  default: vi.fn(() => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
    stop: vi.fn().mockReturnThis(),
  })),
}));

const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

// ── Helpers ────────────────────────────────────────────────────────────────

async function run(args: string[]) {
  const cmd = createExportCommand();
  await cmd.parseAsync(args, { from: 'user' });
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('export command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClient.ping.mockResolvedValue(true);
    mockClient.getDeckNames.mockResolvedValue(['TypeScript', 'Japanese']);
    mockClient.exportPackage.mockResolvedValue(true);
    mockClient.findNotes.mockResolvedValue([101, 102]);
    mockClient.notesInfo.mockResolvedValue(NOTES);
    mockExistsSync.mockReturnValue(true);
    mockStatSync.mockReturnValue({ size: 2048 });
    consoleSpy.mockImplementation(() => {});
  });

  // ── apkg ──────────────────────────────────────────────────────────────────

  describe('--format apkg (default)', () => {
    it('calls exportPackage with the deck and resolved path', async () => {
      await run(['TypeScript', '/tmp/out.apkg']);

      expect(mockClient.exportPackage).toHaveBeenCalledWith(
        'TypeScript',
        path.resolve('/tmp/out.apkg'),
        false
      );
    });

    it('passes includeSched when --include-sched is set', async () => {
      await run(['TypeScript', '/tmp/out.apkg', '--include-sched']);

      expect(mockClient.exportPackage).toHaveBeenCalledWith(
        'TypeScript',
        path.resolve('/tmp/out.apkg'),
        true
      );
    });

    it('warns about cards a filtered deck has borrowed', async () => {
      mockClient.cardsInfo.mockResolvedValueOnce([
        { cardId: 1001, note: 101, ord: 0, deckName: 'Cram' },
      ]);
      await run(['TypeScript', '/tmp/out.apkg', '--include-sched']);

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('1 card(s) of "TypeScript"')
      );
    });

    it('does not call findNotes for apkg format', async () => {
      await run(['TypeScript', '/tmp/out.apkg']);

      expect(mockClient.findNotes).not.toHaveBeenCalled();
    });

    it('exits when deck is not found', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit: 1');
      });

      await expect(run(['NonExistent', '/tmp/out.apkg'])).rejects.toThrow(
        'process.exit: 1'
      );

      expect(mockClient.exportPackage).not.toHaveBeenCalled();
      exitSpy.mockRestore();
    });
  });

  // ── csv ───────────────────────────────────────────────────────────────────

  describe('--format csv', () => {
    it('queries deck notes and writes a CSV file', async () => {
      await run(['TypeScript', '/tmp/out.csv', '--format', 'csv']);

      expect(mockClient.findNotes).toHaveBeenCalledWith('deck:"TypeScript"');
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        path.resolve('/tmp/out.csv'),
        expect.stringContaining('noteId'),
        'utf8'
      );
    });

    it('CSV contains field values', async () => {
      await run(['TypeScript', '/tmp/out.csv', '--format', 'csv']);

      const csv: string = mockWriteFileSync.mock.calls[0][1] as string;
      expect(csv).toContain('What is TypeScript?');
      expect(csv).toContain('A typed superset of JavaScript');
    });

    it('CSV has a header row with field names', async () => {
      await run(['TypeScript', '/tmp/out.csv', '--format', 'csv']);

      const csv: string = mockWriteFileSync.mock.calls[0][1] as string;
      const firstLine = csv.split('\n')[0];
      expect(firstLine).toContain('noteId');
      expect(firstLine).toContain('Front');
      expect(firstLine).toContain('Back');
      expect(firstLine).toContain('tags');
    });

    it('scopes query with --query flag', async () => {
      await run([
        'TypeScript',
        '/tmp/out.csv',
        '--format',
        'csv',
        '--query',
        'tag:beginner',
      ]);

      expect(mockClient.findNotes).toHaveBeenCalledWith(
        'deck:"TypeScript" (tag:beginner)'
      );
    });

    it('does not call exportPackage for csv format', async () => {
      await run(['TypeScript', '/tmp/out.csv', '--format', 'csv']);

      expect(mockClient.exportPackage).not.toHaveBeenCalled();
    });
  });

  // ── json ──────────────────────────────────────────────────────────────────

  describe('--format json', () => {
    it('produces JSON accepted by the shared import parser', async () => {
      await run(['TypeScript', '/tmp/out.json', '--format', 'json']);
      const exported = JSON.parse(mockWriteFileSync.mock.calls[0][1] as string);
      const imported = processJsonCards(
        exported,
        JsonImportOptionsSchema.parse({})
      );
      expect(imported).toHaveLength(NOTES.length);
      expect(imported[0].fields).toEqual({
        Front: NOTES[0].fields.Front.value,
        Back: NOTES[0].fields.Back.value,
      });
      expect(imported[0].tags).toEqual(NOTES[0].tags);
      expect(imported[0].sourceNoteId).toBe(NOTES[0].noteId);
    });
    it('queries deck notes and writes a JSON file', async () => {
      await run(['TypeScript', '/tmp/out.json', '--format', 'json']);

      expect(mockClient.findNotes).toHaveBeenCalledWith('deck:"TypeScript"');
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        path.resolve('/tmp/out.json'),
        expect.stringContaining('"noteId"'),
        'utf8'
      );
    });

    it('JSON is valid and contains note data', async () => {
      await run(['TypeScript', '/tmp/out.json', '--format', 'json']);

      const raw: string = mockWriteFileSync.mock.calls[0][1] as string;
      const parsed = JSON.parse(raw);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed).toHaveLength(2);
      expect(parsed[0]).toMatchObject({
        noteId: 101,
        deckName: 'TypeScript',
        modelName: 'Basic',
        tags: ['ts', 'beginner'],
        fields: {
          Front: 'What is TypeScript?',
          Back: 'A typed superset of JavaScript',
        },
      });
    });

    it('does not call exportPackage for json format', async () => {
      await run(['TypeScript', '/tmp/out.json', '--format', 'json']);

      expect(mockClient.exportPackage).not.toHaveBeenCalled();
    });

    it('uses source deck name as deckName by default', async () => {
      await run(['TypeScript', '/tmp/out.json', '--format', 'json']);

      const raw: string = mockWriteFileSync.mock.calls[0][1] as string;
      const parsed = JSON.parse(raw);
      expect(parsed[0].deckName).toBe('TypeScript');
    });

    it('overrides deckName with --deck-name', async () => {
      await run([
        'TypeScript',
        '/tmp/out.json',
        '--format',
        'json',
        '--deck-name',
        'Grammar',
      ]);

      const raw: string = mockWriteFileSync.mock.calls[0][1] as string;
      const parsed = JSON.parse(raw);
      parsed.forEach((record: any) => {
        expect(record.deckName).toBe('Grammar');
      });
    });
  });

  // ── shared error paths ────────────────────────────────────────────────────

  it('exits on unknown format', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit: 1');
    });

    await expect(
      run(['TypeScript', '/tmp/out.xyz', '--format', 'xlsx'])
    ).rejects.toThrow('process.exit: 1');

    exitSpy.mockRestore();
  });

  it('exits when AnkiConnect is unreachable', async () => {
    mockClient.ping.mockResolvedValue(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit: 1');
    });

    await expect(run(['TypeScript', '/tmp/out.apkg'])).rejects.toThrow(
      'process.exit: 1'
    );

    expect(mockClient.getDeckNames).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  // ── archive ───────────────────────────────────────────────────────────────

  describe('--format archive', () => {
    async function writtenArchive() {
      const [, bytes] = mockWriteFileSync.mock.calls.at(-1)!;
      const zip = await JSZip.loadAsync(bytes as Buffer);
      const files = new Map<string, Uint8Array>();
      for (const name of Object.keys(zip.files)) {
        files.set(name, await zip.files[name].async('uint8array'));
      }
      return readExchangeArchiveFiles(files, sha256Hex);
    }

    it('writes a verifiable archive with models, card decks and media', async () => {
      mockClient.notesInfo.mockResolvedValueOnce([
        NOTES[0],
        {
          ...NOTES[1],
          fields: {
            ...NOTES[1].fields,
            Back: { value: 'A | B <img src="union.png">', order: 1 },
          },
        },
      ]);
      mockClient.retrieveMediaFile.mockImplementation(async (name: string) =>
        name === 'union.png'
          ? Buffer.from('png-bytes').toString('base64')
          : false
      );
      await run(['TypeScript', '/tmp/out.zip', '--format', 'archive']);

      expect(mockClient.findCards).toHaveBeenCalledWith('deck:"TypeScript"');
      expect(mockWriteFileSync.mock.calls.at(-1)![0]).toBe(
        path.resolve('/tmp/out.zip')
      );
      const archive = await writtenArchive();
      expect(archive.manifest.generator.name).toBe('ankiniki-cli');
      const zip = await JSZip.loadAsync(
        mockWriteFileSync.mock.calls.at(-1)![1] as Buffer
      );
      expect(Object.values(zip.files).filter(f => f.dir)).toEqual([]);
      expect(archive.models.map(m => m.name)).toEqual(['Basic']);
      expect(archive.notes.map(n => n.noteId)).toEqual([101, 102]);
      expect(archive.cards.map(c => c.deckName)).toEqual([
        'TypeScript',
        'TypeScript',
      ]);
      expect(archive.media.map(m => m.name)).toEqual(['union.png']);
      expect(
        Buffer.from(archive.mediaBytes.get(archive.media[0].path)!).toString()
      ).toBe('png-bytes');
      mockClient.retrieveMediaFile.mockResolvedValue(false);
    });

    it('defaults the output name to <deck>.zip', async () => {
      await run(['TypeScript', '--format', 'archive']);
      expect(mockWriteFileSync.mock.calls.at(-1)![0]).toBe(
        path.resolve(process.cwd(), 'TypeScript.zip')
      );
    });

    it('rejects --deck-name and writes nothing', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit: 1');
      });
      await expect(
        run(['TypeScript', '--format', 'archive', '--deck-name', 'Other'])
      ).rejects.toThrow('process.exit: 1');
      expect(mockWriteFileSync).not.toHaveBeenCalled();
      exitSpy.mockRestore();
    });

    it('writes nothing when AnkiConnect lacks a required action', async () => {
      mockClient.supportedActions.mockImplementationOnce(
        async (actions: string[]) =>
          actions.filter(a => a !== 'retrieveMediaFile')
      );
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit: 1');
      });
      await expect(
        run(['TypeScript', '/tmp/out.zip', '--format', 'archive'])
      ).rejects.toThrow('process.exit: 1');
      expect(mockWriteFileSync).not.toHaveBeenCalled();
      exitSpy.mockRestore();
    });
  });
});
