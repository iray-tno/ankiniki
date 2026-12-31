import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { AnkiModelDefinition } from '../anki-client';
import {
  buildExchangeArchiveFiles,
  readExchangeArchiveFiles,
  type ExchangeArchive,
  type ExchangeArchiveInput,
  type ExchangeModel,
} from '../anki-exchange-archive';
import {
  EXCHANGE_PLAN_ACTIONS,
  planExchangeArchiveImport,
  type ExchangeImportTarget,
} from '../anki-exchange-plan';
import { exchange, importScenario } from './fake-anki';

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
const mediaBytes = Object.fromEntries(
  Object.entries(fixture.mediaFiles).map(([name, path]) => [
    name,
    readFileSync(new URL(path, fixtureDir)),
  ])
);

function archive(): ExchangeArchive {
  const { mediaFiles, ...rest } = structuredClone(fixture);
  return readExchangeArchiveFiles(
    buildExchangeArchiveFiles(
      {
        ...rest,
        media: Object.keys(mediaFiles).map(name => ({
          name,
          bytes: new Uint8Array(mediaBytes[name]),
        })),
      },
      sha256
    ),
    sha256
  );
}

function definition(model: ExchangeModel): AnkiModelDefinition {
  return {
    id: 1,
    name: model.name,
    type: model.kind === 'cloze' ? 1 : 0,
    flds: model.fields.map((name, ord) => ({ name, ord })),
    tmpls: model.templates.map((t, ord) => ({
      name: t.name,
      ord,
      qfmt: t.front,
      afmt: t.back,
    })),
    css: model.css,
  };
}

/** A read-only fake Anki. Any write action would be a test failure. */
function target(
  state: {
    models?: AnkiModelDefinition[];
    media?: Record<string, Uint8Array | Buffer>;
    decks?: string[];
    addable?: (note: Record<string, unknown>) => boolean;
  } = {},
  overrides: Partial<ExchangeImportTarget> = {}
) {
  const models = state.models ?? [];
  return {
    supportedActions: vi.fn(async (actions: string[]) => actions),
    getDeckNames: vi.fn(async () => state.decks ?? ['Default']),
    defaultDeckName: vi.fn(async () => 'Default'),
    modelNames: vi.fn(async () => models.map(m => m.name)),
    findModelsByName: vi.fn(async (names: string[]) =>
      models.filter(m => names.includes(m.name))
    ),
    retrieveMediaFile: vi.fn(async (name: string) =>
      state.media && name in state.media
        ? Buffer.from(state.media[name]).toString('base64')
        : (false as const)
    ),
    canAddNotes: vi.fn(async (notes: Record<string, unknown>[]) =>
      notes.map(note => state.addable?.(note) ?? true)
    ),
    ...overrides,
  };
}

describe('planning an archive import', () => {
  it('creates everything in an empty collection', async () => {
    const plan = await planExchangeArchiveImport(archive(), target(), sha256);
    expect(plan.summary).toEqual({
      modelsToCreate: 3,
      modelConflicts: 0,
      mediaToStore: 3,
      mediaIdentical: 0,
      mediaConflicts: 0,
      decksToCreate: 4,
      notesToCreate: 3,
      cardMoves: 1,
      notesBlocked: 0,
    });
    expect(plan.canApply).toBe(true);
    expect(plan.notes[0]).toEqual({
      noteId: 1700000000001,
      action: 'create',
      deckName: 'Programming::Basics',
      moves: [{ ord: 1, deckName: 'Review::Reversed' }],
    });
  });

  it('matches identical models and media, and checks duplicates for them', async () => {
    const t = target({
      models: fixture.models.map(definition),
      media: mediaBytes,
      decks: ['Programming::Basics', 'Programming::Memory'],
      addable: note =>
        (note.fields as Record<string, string>).Question === undefined,
    });
    const plan = await planExchangeArchiveImport(archive(), t, sha256);
    expect(plan.models.every(m => m.action === 'match')).toBe(true);
    expect(plan.media.every(m => m.action === 'skip-identical')).toBe(true);
    expect(
      plan.decks.filter(d => d.action === 'create').map(d => d.name)
    ).toEqual(['Programming::Rust', 'Review::Reversed']);
    expect(plan.notes.find(n => n.noteId === 1700000000003)).toEqual({
      noteId: 1700000000003,
      action: 'blocked',
      reason: 'duplicate-or-empty',
    });
    expect(plan.canApply).toBe(false);
    // The duplicate check uses each note's first deck and raw fields.
    expect(t.canAddNotes.mock.calls[0][0][0]).toEqual({
      deckName: 'Programming::Basics',
      modelName: 'Basic (and reversed card)',
      fields: fixture.notes[0].fields,
      tags: fixture.notes[0].tags,
    });
  });

  it('checks notes for a new deck in the default deck', async () => {
    const decks = ['Aaa filtered', 'Standard', 'Programming::Basics'];
    const t = target(
      {
        models: fixture.models.map(definition),
        decks,
        // As AnkiConnect, which refuses missing and filtered decks.
        addable: note => decks.slice(1).includes(note.deckName as string),
      },
      { defaultDeckName: vi.fn(async () => 'Standard') }
    );
    const plan = await planExchangeArchiveImport(archive(), t, sha256);
    expect(plan.canApply).toBe(true);
    expect(plan.summary.decksToCreate).toBeGreaterThan(0);
    expect(plan.notes.map(n => n.action === 'create' && n.deckName)).toContain(
      'Programming::Memory'
    );
  });

  it('reports model differences and blocks their notes', async () => {
    const changed = definition(fixture.models[2]);
    changed.flds = [...changed.flds]
      .reverse()
      .map((field, ord) => ({ name: field.name, ord }));
    changed.css = '';
    changed.tmpls[0].qfmt = '{{Question}}';
    const plan = await planExchangeArchiveImport(
      archive(),
      target({ models: [changed] }),
      sha256
    );
    const conflict = plan.models.find(m => m.name === '日本語ノート');
    expect(conflict).toEqual({
      name: '日本語ノート',
      action: 'conflict',
      differences: [
        'fields are [Source, Explanation, Code, Question], archive has [Question, Code, Explanation, Source]',
        'template "表" front differs',
        'CSS differs',
      ],
    });
    expect(plan.notes.find(n => n.noteId === 1700000000003)).toMatchObject({
      action: 'blocked',
      reason: 'model-conflict',
    });
    expect(plan.summary.modelConflicts).toBe(1);
  });

  it('detects same-name media with different content', async () => {
    const plan = await planExchangeArchiveImport(
      archive(),
      target({ media: { 'diagram.svg': Buffer.from('<svg/>') } }),
      sha256
    );
    expect(plan.media.find(m => m.name === 'diagram.svg')).toEqual({
      name: 'diagram.svg',
      action: 'conflict',
    });
    expect(plan.canApply).toBe(false);
  });

  it('stops before reading when actions are unsupported', async () => {
    const t = target(
      {},
      {
        supportedActions: vi.fn(async (actions: string[]) =>
          actions.filter(a => a !== 'canAddNotes')
        ),
      }
    );
    await expect(
      planExchangeArchiveImport(archive(), t, sha256)
    ).rejects.toThrow(/cannot plan an archive import[\s\S]*canAddNotes/);
    expect(t.modelNames).not.toHaveBeenCalled();
    expect(t.supportedActions).toHaveBeenCalledWith([...EXCHANGE_PLAN_ACTIONS]);
  });

  // The Rust core compares its plans with the same files.
  // UPDATE_EXCHANGE_EXPECTED=1 rewrites them after an intended change.
  it.each([
    'empty-collection',
    'already-present',
    'conflicts',
    'interop-edge-cases',
  ])('plans the shared scenario %s as recorded', async name => {
    const { archive: scenarioArchive, anki: t } = importScenario(name);
    const plan = await planExchangeArchiveImport(scenarioArchive, t, sha256);
    const actual = {
      canAddNotes: t.canAddNotes.mock.calls[0]?.[0] ?? [],
      plan,
    };
    const expectedFile = new URL(
      `import-plans/expected/${name}.json`,
      exchange
    );
    if (process.env.UPDATE_EXCHANGE_EXPECTED) {
      writeFileSync(expectedFile, `${JSON.stringify(actual, null, 2)}\n`);
    }
    expect(actual).toEqual(JSON.parse(readFileSync(expectedFile, 'utf8')));
  });
});
