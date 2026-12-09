import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ImportNoteTarget } from '@ankiniki/shared';

// Import must talk to AnkiConnect directly: any backend/HTTP use is a failure.
vi.mock('../backend-manager', () => ({
  BackendManager: {
    ensure: vi.fn(() => {
      throw new Error('note import must not start the backend');
    }),
  },
}));
vi.mock('axios', () => ({
  default: {
    post: vi.fn(() => {
      throw new Error('note import must not use HTTP to the backend');
    }),
  },
}));

const { importCommand, runImport } = await import('../commands/import');

const records: Array<{
  deckName: string;
  modelName: string;
  tags: string[];
  fields: Record<string, string>;
}> = JSON.parse(
  fs.readFileSync(
    fileURLToPath(
      new URL('../../../../docs/examples/json/anki-notes.json', import.meta.url)
    ),
    'utf8'
  )
);

let root: string;
let writes: Array<{
  deck: string;
  model: string;
  fields: Record<string, string>;
  tags?: string[];
}>;
let target: ImportNoteTarget & { createdDecks: string[] };
let models: Map<string, string[]>;
const previousExitCode = process.exitCode;

function file(name: string, content: string) {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

function output() {
  return vi
    .mocked(console.log)
    .mock.calls.map(call => call.join(' '))
    .join('\n');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-import-test-'));
  writes = [];
  models = new Map(
    records.map(record => [record.modelName, Object.keys(record.fields)])
  );
  models.set('Basic', ['Front', 'Back']);
  const decks = new Set(['Default']);
  const createdDecks: string[] = [];
  target = {
    createdDecks,
    modelNames: vi.fn(async () => [...models.keys()]),
    modelFieldNames: vi.fn(async (model: string) => models.get(model) ?? []),
    getDeckNames: vi.fn(async () => [...decks]),
    ensureDeckExists: vi.fn(async (deck: string, existing: Set<string>) => {
      if (!existing.has(deck)) {
        createdDecks.push(deck);
        existing.add(deck);
      }
      return true;
    }),
    addNote: vi.fn(async (deck, model, fields, tags) => {
      writes.push({ deck, model, fields, tags });
      return 1000 + writes.length;
    }),
  };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('in-process note import', () => {
  it('imports exported JSON records with raw fields and tags unchanged', async () => {
    const input = file('notes.json', JSON.stringify(records));
    await runImport(input, 'json', { deckName: 'Copy' }, target);
    expect(writes).toEqual(
      records.map(record => ({
        deck: 'Copy',
        model: record.modelName,
        fields: record.fields,
        tags: record.tags,
      }))
    );
    expect(target.createdDecks).toEqual(['Copy']);
    expect(process.exitCode).toBeUndefined();
    expect(output()).toContain(`Imported: ${records.length}`);
  });

  it('previews without writing and checks models in preview', async () => {
    const input = file('notes.json', JSON.stringify(records));
    await runImport(input, 'json', { preview: true }, target);
    expect(target.addNote).not.toHaveBeenCalled();
    expect(target.ensureDeckExists).not.toHaveBeenCalled();
    expect(target.modelFieldNames).toHaveBeenCalled();
    expect(output()).toContain(`Valid cards: ${records.length}`);
    expect(output()).toContain('Code:');
    expect(process.exitCode).toBeUndefined();

    models.delete(records[0].modelName);
    await runImport(input, 'json', { dryRun: true }, target);
    expect(target.addNote).not.toHaveBeenCalled();
    expect(output()).toContain(
      `Model '${records[0].modelName}' does not exist`
    );
    expect(process.exitCode).toBe(1);
  });

  it('refuses mismatched fields and reports failures with exit code 1', async () => {
    models.set(records[0].modelName, ['Front']);
    const input = file('notes.json', JSON.stringify(records));
    await runImport(input, 'json', {}, target);
    expect(writes).toHaveLength(records.length - 1);
    expect(output()).toContain('extra: Back');
    expect(process.exitCode).toBe(1);
  });

  it('imports authoring JSON with model mapping and import tags', async () => {
    const input = file(
      'cards.json',
      JSON.stringify([{ front: 'Q', back: 'A', deck: 'JS', tags: ['js'] }])
    );
    await runImport(input, 'json', { tags: 'extra' }, target);
    expect(writes).toEqual([
      {
        deck: 'JS',
        model: 'Basic',
        fields: { Front: 'Q', Back: 'A' },
        tags: expect.arrayContaining(['js', 'extra']),
      },
    ]);
  });

  it('imports CSV with a custom column mapping', async () => {
    const input = file(
      'cards.csv',
      'Question;Answer;Subject\nWhat is a closure?;A function;JS\n'
    );
    await runImport(
      input,
      'csv',
      {
        delimiter: ';',
        mapping: '{"front":"Question","back":"Answer","deck":"Subject"}',
      },
      target
    );
    expect(writes).toMatchObject([
      {
        deck: 'JS',
        model: 'Basic',
        fields: { Front: 'What is a closure?', Back: 'A function' },
      },
    ]);
  });

  it('previews CSV columns without writing', async () => {
    const input = file('cards.csv', 'Front,Back\nQ,A\n');
    await runImport(input, 'csv', { preview: true }, target);
    expect(target.addNote).not.toHaveBeenCalled();
    expect(output()).toContain('Detected columns: Front, Back');
  });

  it('imports Markdown cards', async () => {
    const input = file(
      'cards.md',
      '---\ndeck: Notes\ntags: [md]\n---\n\n## Card 1\n**Front:** Q1\n**Back:** A1\n'
    );
    await runImport(input, 'markdown', {}, target);
    expect(writes).toMatchObject([
      { deck: 'Notes', fields: { Front: 'Q1', Back: 'A1' } },
    ]);
  });

  it.each([
    ['notes.json', '{', 'Invalid JSON format in import file'],
    ['cards.csv', 'Front,Back\nQ,A\n', 'Invalid mapping JSON'],
  ])('rejects bad input in %s', async (name, content, message) => {
    const input = file(name, content);
    await expect(
      runImport(
        input,
        name.endsWith('.csv') ? 'csv' : 'json',
        { mapping: '{' },
        target
      )
    ).rejects.toThrow(message);
    expect(target.addNote).not.toHaveBeenCalled();
  });
});

describe('note import command', () => {
  it('reports a missing file with exit code 1', async () => {
    await importCommand.parseAsync([
      'node',
      'import',
      path.join(root, 'missing.json'),
    ]);
    expect(vi.mocked(console.error).mock.calls[0][0]).toContain(
      'File not found'
    );
    expect(process.exitCode).toBe(1);
  });
});
