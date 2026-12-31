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
import {
  applyExchangeArchiveUpdate,
  planExchangeArchiveUpdate,
} from '../anki-exchange-update';
import {
  contentArchiveInput,
  inLessonOrder,
  keepNoteTypeLooks,
  practicesOnlyInAnki,
} from '../content-archive';
import {
  AnyContentPackageSchema,
  type AnyContentPackage,
} from '../content-package';
import { exchange, fakeAnki, sha256 } from './fake-anki';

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

describe('sending a lesson to Anki', () => {
  type Lesson = Extract<AnyContentPackage, { formatVersion: 2 }>;

  /** An Anki that has the lesson, and a way to send another version of it. */
  async function sent() {
    const { anki, state } = fakeAnki();
    const send = async (content: AnyContentPackage) => {
      const source = await keepNoteTypeLooks(
        inLessonOrder(
          readExchangeArchiveFiles(
            buildExchangeArchiveFiles(archive(content), sha256),
            sha256
          ),
          content
        ),
        anki
      );
      const plan = await planExchangeArchiveUpdate(source, anki, sha256);
      const result = plan.canApply
        ? await applyExchangeArchiveUpdate(source, plan, anki)
        : undefined;
      return { plan, result };
    };
    const { result } = await send(lesson('speaking'));
    expect(result).toMatchObject({ warnings: [], notesUpdated: [] });
    expect(result!.notesAdded).toHaveLength(3);
    return { anki, state, send };
  }

  it('adds what is new and changes only what changed', async () => {
    const { state, send } = await sent();
    const again = await send(lesson('speaking'));
    expect(again.plan.unchanged).toHaveLength(3);

    const next = lesson('speaking') as Lesson;
    next.revision = 2;
    next.items[0].answer.text = 'Give me a second to think.';
    next.items.push({ ...structuredClone(next.items[2]), itemId: 'added' });
    const { plan, result } = await send(next);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].fields.map(field => field.name)).toEqual(['Answer']);
    expect(result!.notesUpdated).toHaveLength(1);
    expect(result!.notesAdded).toHaveLength(1);
    expect(state.notes.size).toBe(4);
  });

  it('adds new notes in the order of the lesson, after the others', async () => {
    const { state, send } = await sent();
    const items = () =>
      [...state.notes.values()].map(n => n.fields.ContentId.split('/')[1]);
    const first = lesson('speaking').items.map(item => item.itemId);
    expect(items()).toEqual(first);

    const next = lesson('speaking') as Lesson;
    const added = ['q1', 'q2', 'q3', 'q4', 'q5'];
    next.items.unshift(
      ...added.map(itemId => ({ ...structuredClone(next.items[0]), itemId }))
    );
    await send(next);
    expect(items()).toEqual([...first, ...added]);
  });

  it('leaves the look of the cards to the user', async () => {
    const { state, send } = await sent();
    const [model] = state.models;
    model.css = '.card { font-family: serif; }';
    model.tmpls[0].qfmt = '{{Prompt}}';
    const next = lesson('speaking') as Lesson;
    next.items[0].answer.text = 'Give me a second to think.';
    const { result } = await send(next);
    expect(result!.notesUpdated).toHaveLength(1);
    expect(state.models).toHaveLength(1);
    expect(state.models[0].css).toBe('.card { font-family: serif; }');

    // Other fields are another matter: there is no place for the lesson's text.
    model.flds.pop();
    expect((await send(next)).plan.canApply).toBe(false);
  });

  it('names what the lesson no longer has, and deletes nothing', async () => {
    const { anki, state } = await sent();
    const next = lesson('speaking') as Lesson;
    expect(await practicesOnlyInAnki(next, anki)).toEqual([]);
    next.items.shift();
    next.items[0].itemId = 'renamed';
    expect(await practicesOnlyInAnki(next, anki)).toEqual([
      'ankiniki.example.speaking/looks-good-except/speak',
      'ankiniki.example.speaking/think-for-a-second/speak',
    ]);
    expect(state.notes.size).toBe(3);

    // Another lesson with a similar name is not this one.
    next.packageId = 'ankiniki.example.speak';
    expect(await practicesOnlyInAnki(next, anki)).toEqual([]);
    next.packageId = 'a_b';
    await practicesOnlyInAnki(next, anki);
    expect(anki.findNotes).toHaveBeenLastCalledWith('"ContentId:a\\_b/*"');
  });
});
