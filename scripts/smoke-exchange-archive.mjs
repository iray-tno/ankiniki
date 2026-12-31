// Runs the built CLI's `export --format archive` against an AnkiConnect stub
// that holds the basic-archive fixture and verifies the written zip, then
// imports that zip into a second, empty stub and checks what was written.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const JSZip = require('jszip');

const fixtureDir = join(root, 'docs/examples/exchange/basic-archive');
const fixture = JSON.parse(
  readFileSync(join(fixtureDir, 'input.json'), 'utf8')
);
const media = Object.fromEntries(
  Object.entries(fixture.mediaFiles).map(([name, path]) => [
    name,
    readFileSync(join(fixtureDir, path)),
  ])
);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const scratchRoot = join(root, 'temp');
mkdirSync(scratchRoot, { recursive: true });
const scratch = mkdtempSync(join(scratchRoot, 'archive-smoke-'));
const actions = [];

const cards = fixture.cards.map(card => ({
  cardId: card.cardId,
  note: card.noteId,
  ord: card.ord,
  deckName: card.deckName,
}));

const fakeAnki = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const { action, params } = JSON.parse(body);
  actions.push(action);
  let result;
  switch (action) {
    case 'version':
      result = 6;
      break;
    case 'deckNames':
      result = ['Programming', 'Review::Reversed'];
      break;
    case 'deckNamesAndIds':
      result = { Default: 1 };
      break;
    case 'modelNames':
      result = fixture.models.map(m => m.name);
      break;
    case 'canAddNotes':
      result = params.notes.map(() => true);
      break;
    case 'apiReflect':
      result = { scopes: ['actions'], actions: params.actions };
      break;
    case 'findCards': {
      const deck = /^deck:"(.*)"/.exec(params.query)[1];
      result = cards
        .filter(c => c.deckName === deck || c.deckName.startsWith(`${deck}::`))
        .map(c => c.cardId);
      break;
    }
    case 'cardsInfo':
      result = cards.filter(c => params.cards.includes(c.cardId));
      break;
    case 'notesInfo':
      result = fixture.notes
        .filter(n => params.notes.includes(n.noteId))
        .map(n => ({
          noteId: n.noteId,
          modelName: n.modelName,
          tags: n.tags,
          fields: Object.fromEntries(
            Object.entries(n.fields).map(([name, value], order) => [
              name,
              { value, order },
            ])
          ),
          cards: cards.filter(c => c.note === n.noteId).map(c => c.cardId),
        }));
      break;
    case 'findModelsByName':
      result = fixture.models
        .filter(m => params.modelNames.includes(m.name))
        .map((m, id) => ({
          id: id + 1,
          name: m.name,
          type: m.kind === 'cloze' ? 1 : 0,
          flds: m.fields.map((name, ord) => ({ name, ord })),
          tmpls: m.templates.map((t, ord) => ({
            name: t.name,
            ord,
            qfmt: t.front,
            afmt: t.back,
          })),
          css: m.css,
        }));
      break;
    case 'retrieveMediaFile':
      result =
        params.filename in media
          ? media[params.filename].toString('base64')
          : false;
      break;
    default:
      res.end(JSON.stringify({ result: null, error: `unexpected ${action}` }));
      return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ result, error: null }));
});

// An empty collection that accepts writes, with Anki-like card generation
// (one card per template, or one per cloze number) and first-field duplicates.
const target = {
  models: [],
  decks: ['Default'],
  media: {},
  notes: [],
  cards: [],
};
let nextId = 1;
const firstField = (modelName, fields) =>
  fields[target.models.find(m => m.name === modelName).flds[0].name];
const isDuplicate = (modelName, fields) =>
  target.notes.some(
    n =>
      n.modelName === modelName &&
      firstField(modelName, n.fields) === firstField(modelName, fields)
  );
const noteInfo = ({ noteId, modelName, tags, fields }) => ({
  noteId,
  modelName,
  tags,
  mod: 0,
  fields: Object.fromEntries(
    Object.entries(fields).map(([name, value], order) => [
      name,
      { value, order },
    ])
  ),
});

const emptyAnki = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const { action, params } = JSON.parse(body);
  const reply = (result, error = null) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ result, error }));
  };
  switch (action) {
    case 'version':
      return reply(6);
    case 'apiReflect':
      return reply({ scopes: ['actions'], actions: params.actions });
    case 'deckNames':
      return reply(target.decks);
    case 'modelNames':
      return reply(target.models.map(m => m.name));
    case 'findModelsByName':
      return reply(
        target.models.filter(m => params.modelNames.includes(m.name))
      );
    case 'getMediaFilesNames':
      return reply(Object.keys(target.media));
    case 'getMediaDirPath':
      return reply(join(scratch, 'media-on-another-computer'));
    case 'deleteMediaFile':
      delete target.media[params.filename];
      return reply(null);
    case 'retrieveMediaFile':
      return reply(target.media[params.filename] ?? false);
    case 'canAddNotes':
      // AnkiConnect also refuses a deck that does not exist.
      return reply(
        params.notes.map(
          n =>
            target.decks.includes(n.deckName) &&
            !isDuplicate(n.modelName, n.fields)
        )
      );
    case 'deckNamesAndIds':
      return reply(
        Object.fromEntries(target.decks.map((name, i) => [name, i + 1]))
      );
    case 'createModel':
      if (target.models.some(m => m.name === params.modelName)) {
        return reply(null, 'Model name already exists');
      }
      target.models.push({
        id: nextId++,
        name: params.modelName,
        type: params.isCloze ? 1 : 0,
        flds: params.inOrderFields.map((name, ord) => ({ name, ord })),
        tmpls: params.cardTemplates.map((t, ord) => ({
          name: t.Name,
          ord,
          qfmt: t.Front,
          afmt: t.Back,
        })),
        css: params.css,
      });
      return reply({});
    case 'createDeck':
      if (!target.decks.includes(params.deck)) target.decks.push(params.deck);
      return reply(nextId++);
    case 'storeMediaFile':
      if (params.deleteExisting !== false) {
        return reply(null, 'the import must not overwrite media');
      }
      if (params.filename in target.media) {
        return reply(null, 'unexpected existing media');
      }
      target.media[params.filename] = params.data;
      return reply(params.filename);
    case 'addNote': {
      const { deckName, modelName, fields, tags } = params.note;
      const model = target.models.find(m => m.name === modelName);
      if (!model) return reply(null, `model was not found: ${modelName}`);
      if (isDuplicate(modelName, fields)) {
        return reply(null, 'cannot create note because it is a duplicate');
      }
      const ords =
        model.type === 1
          ? [
              ...new Set(
                [
                  ...Object.values(fields)
                    .join('')
                    .matchAll(/\{\{c(\d+)::/g),
                ].map(m => Number(m[1]) - 1)
              ),
            ]
          : model.tmpls.map(t => t.ord);
      const noteId = nextId++;
      for (const ord of ords) {
        target.cards.push({ cardId: nextId++, note: noteId, ord, deckName });
      }
      target.notes.push({ noteId, modelName, fields, tags });
      return reply(noteId);
    }
    case 'findNotes': {
      const query = params.query.replace(/\\(.)/g, '$1');
      const [, deck] = /^deck:"(.*)"$/.exec(query) ?? [];
      if (deck !== undefined) {
        const found = target.cards.filter(c =>
          `${c.deckName}::`.startsWith(`${deck}::`)
        );
        return reply([...new Set(found.map(c => c.note))]);
      }
      const [, prefix] = /^"ContentId:(.*)\*"$/.exec(query) ?? [];
      return reply(
        target.notes
          .filter(n =>
            prefix === undefined
              ? query === '' || query === `"note:${n.modelName}"`
              : n.fields.ContentId?.startsWith(prefix)
          )
          .map(n => n.noteId)
      );
    }
    case 'modelFieldNames':
      return reply(
        target.models
          .find(m => m.name === params.modelName)
          .flds.map(field => field.name)
      );
    case 'updateNote':
    case 'updateNoteFields': {
      const note = target.notes.find(n => n.noteId === params.note.id);
      Object.assign(note.fields, params.note.fields);
      if (params.note.tags) note.tags = params.note.tags;
      return reply(null);
    }
    case 'notesInfo':
      return reply(
        params.notes.map(id => ({
          ...noteInfo(target.notes.find(n => n.noteId === id)),
          cards: target.cards.filter(c => c.note === id).map(c => c.cardId),
        }))
      );
    case 'cardsInfo':
      return reply(target.cards.filter(c => params.cards.includes(c.cardId)));
    case 'changeDeck':
      for (const card of target.cards) {
        if (params.cards.includes(card.cardId)) card.deckName = params.deck;
      }
      return reply(null);
    default:
      return reply(null, `unexpected ${action}`);
  }
});

const execute = promisify(execFile);

try {
  await new Promise(done => fakeAnki.listen(0, '127.0.0.1', done));
  await new Promise(done => emptyAnki.listen(0, '127.0.0.1', done));
  const writeConfig = (name, server) => {
    const path = join(scratch, name);
    writeFileSync(
      path,
      JSON.stringify({
        ankiConnectUrl: `http://127.0.0.1:${server.address().port}`,
      })
    );
    return path;
  };
  const sourceConfig = writeConfig('source.json', fakeAnki);
  const targetConfig = writeConfig('target.json', emptyAnki);
  const output = join(scratch, 'programming.zip');
  const cli = (args, configPath = sourceConfig) =>
    execute(process.execPath, [join(root, 'apps/cli/dist/index.js'), ...args], {
      cwd: root,
      windowsHide: true,
      timeout: 15000,
      env: {
        ...process.env,
        ANKINIKI_CONFIG_PATH: configPath,
        ANKINIKI_UPDATES_PATH: join(scratch, 'updates'),
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
      },
    });
  await cli(['export', 'Programming', output, '--format', 'archive']);

  // Verified independently of @ankiniki/shared (covered by its unit tests).
  const zip = await JSZip.loadAsync(readFileSync(output));
  const files = new Map();
  for (const name of Object.keys(zip.files)) {
    files.set(name, Buffer.from(await zip.files[name].async('uint8array')));
  }
  const json = name => JSON.parse(files.get(name).toString('utf8'));
  const manifest = json('manifest.json');
  assert.equal(manifest.format, 'ankiniki-exchange');
  assert.equal(manifest.formatVersion, 1);
  assert.equal(manifest.guarantees.scheduling, false);
  assert.deepEqual(
    [...files.keys()].sort(),
    ['manifest.json', ...manifest.files.map(file => file.path)].sort()
  );
  for (const file of manifest.files) {
    assert.equal(sha256(files.get(file.path)), file.sha256, file.path);
  }

  assert.deepEqual(json('notes.json'), fixture.notes);
  assert.deepEqual(
    json('cards.json').map(c => [c.cardId, c.deckName]),
    fixture.cards.map(c => [c.cardId, c.deckName])
  );
  assert.deepEqual(
    json('models.json'),
    [...fixture.models].sort((x, y) => (x.name < y.name ? -1 : 1))
  );
  const mediaIndex = json('media.json');
  assert.deepEqual(
    mediaIndex.map(m => m.name),
    Object.keys(media).sort()
  );
  for (const entry of mediaIndex) {
    assert.deepEqual(files.get(entry.path), media[entry.name], entry.name);
  }
  // Previewing the archive against the same collection: everything matches.
  const preview = await cli(['note', 'import', output, '--preview']);
  assert.match(
    preview.stdout,
    /Models: 0 to create, 3 identical, 0 conflicting/
  );
  assert.match(preview.stdout, /Media: 0 to store, 3 already identical/);
  assert.match(preview.stdout, /Notes: 3 to create as new notes/);
  assert.ok(
    !actions.some(a => /^(add|update|delete|store|change|create)/.test(a)),
    `Export and preview must only read from Anki; saw ${[...new Set(actions)].join(', ')}`
  );

  // Importing into an empty collection writes the archive's content.
  const imported = await cli(['note', 'import', output], targetConfig);
  assert.match(imported.stdout, /Import complete/);
  assert.deepEqual(
    target.models
      .map(m => ({
        name: m.name,
        kind: m.type === 1 ? 'cloze' : 'standard',
        fields: m.flds.map(f => f.name),
        templates: m.tmpls.map(t => ({
          name: t.name,
          front: t.qfmt,
          back: t.afmt,
        })),
        css: m.css,
      }))
      .sort((x, y) => (x.name < y.name ? -1 : 1)),
    [...fixture.models].sort((x, y) => (x.name < y.name ? -1 : 1))
  );
  for (const [name, bytes] of Object.entries(media)) {
    assert.deepEqual(Buffer.from(target.media[name], 'base64'), bytes, name);
  }
  const sourceNoteOf = note =>
    fixture.notes.find(
      n =>
        n.modelName === note.modelName &&
        JSON.stringify(n.fields) === JSON.stringify(note.fields)
    );
  assert.deepEqual(
    target.notes.map(n => {
      const source = sourceNoteOf(n);
      return [source.noteId, n.tags];
    }),
    fixture.notes.map(n => [n.noteId, n.tags])
  );
  assert.deepEqual(
    target.cards
      .map(card => {
        const note = target.notes.find(n => n.noteId === card.note);
        return `${sourceNoteOf(note).noteId}/${card.ord}=${card.deckName}`;
      })
      .sort(),
    fixture.cards.map(c => `${c.noteId}/${c.ord}=${c.deckName}`).sort()
  );

  // Importing the same archive again is refused before writing: the notes are duplicates.
  await assert.rejects(
    cli(['note', 'import', output], targetConfig),
    error =>
      error.code === 1 &&
      /3 blocked/.test(error.stdout) &&
      /Nothing was written/.test(error.stdout)
  );
  assert.equal(target.notes.length, fixture.notes.length);

  // An update restores a changed field without adding notes, but only when confirmed.
  const original = structuredClone(target.notes);
  target.notes[0].fields.Back = 'changed';
  await assert.rejects(
    cli(['note', 'import', output, '--update'], targetConfig),
    error => error.code === 1 && /add --yes/.test(error.stderr)
  );
  assert.equal(target.notes[0].fields.Back, 'changed');
  const updated = await cli(
    ['note', 'import', output, '--update', '--yes'],
    targetConfig
  );
  assert.match(
    updated.stdout,
    /Existing notes: 1 to update, 2 unchanged, 0 blocked/
  );
  assert.deepEqual(target.notes, original);
  const undone = await cli(['note', 'undo', '--yes'], targetConfig);
  assert.match(undone.stdout, /Changed 1 note\(s\) back/);
  assert.equal(target.notes[0].fields.Back, 'changed');
  await assert.rejects(
    cli(['note', 'import', output, '--yes'], targetConfig),
    error => error.code === 1 && /need --update/.test(error.stderr)
  );

  // An edited JSON export changes its notes and adds the entries without an ID.
  const exported = join(scratch, 'notes.json');
  await cli(
    ['export', 'Programming::Basics', exported, '--format', 'json'],
    targetConfig
  );
  const importJson = (...args) =>
    cli(['note', 'import', exported, '--update', ...args], targetConfig);
  assert.match((await importJson()).stdout, /Nothing to write/);
  const beforeJson = structuredClone(target.notes);
  const records = JSON.parse(readFileSync(exported, 'utf8'));
  const edited = records.find(n => n.noteId === target.notes[0].noteId);
  edited.fields.Back = 'from JSON';
  edited.tags = ['json'];
  const { noteId: _, ...added } = structuredClone(edited);
  added.fields.Front = 'added from JSON';
  writeFileSync(exported, JSON.stringify([...records, added]));
  await importJson('--preview');
  assert.deepEqual(target.notes, beforeJson);
  assert.match(
    (await importJson('--yes')).stdout,
    /Updated 1 note\(s\), added 1 note\(s\)/
  );
  assert.equal(target.notes[0].fields.Back, 'from JSON');
  assert.deepEqual(target.notes[0].tags, ['json']);
  assert.equal(target.notes.at(-1).fields.Front, 'added from JSON');
  await cli(['note', 'undo', '--yes'], targetConfig);
  assert.deepEqual(target.notes[0].fields, beforeJson[0].fields);
  assert.deepEqual(
    [...target.notes[0].tags].sort(),
    [...beforeJson[0].tags].sort()
  );

  // A lesson goes to the same Anki in one step, and again after it changed.
  const lesson = join(scratch, 'speaking.md');
  const source = readFileSync(
    join(root, 'docs/examples/content/speaking/lesson.md'),
    'utf8'
  );
  writeFileSync(lesson, source);
  const push = (...args) =>
    cli(
      ['content', 'push', lesson, '--deck', 'English::Speaking', ...args],
      targetConfig
    );
  const before = target.notes.length;
  await push('--preview');
  assert.equal(target.notes.length, before);
  await push();
  const spoken = target.notes.slice(before);
  assert.deepEqual(
    spoken.map(note => note.fields.ContentId.split('/')[1]),
    [...source.matchAll(/^## item: (.*)$/gm)].map(([, item]) => item)
  );
  assert.deepEqual(
    target.cards.slice(-3).map(card => card.deckName),
    Array(3).fill('English::Speaking')
  );
  assert.match((await push()).stdout, /Nothing to write/);
  const [removed, ...items] = source.split('## item: ').slice(1);
  writeFileSync(
    lesson,
    [
      source.split('## item: ')[0],
      ...items.map(item => item.replace('unexpected', 'unforeseen')),
      removed.replace(/^\S+/, 'renamed'),
    ].join('## item: ')
  );
  const texts = () => target.notes.map(note => note.fields.Answer);
  // Another lesson, whose note type exists but whose deck does not (#257).
  const other = join(scratch, 'other.md');
  writeFileSync(
    other,
    source
      .replace(/^packageId: .*$/m, 'packageId: other.lesson')
      .replaceAll('### Answer\n\n', '### Answer\n\nWell, ')
  );
  const pushOther = await cli(
    ['content', 'push', other, '--deck', 'New::Deck'],
    targetConfig
  );
  assert.match(pushOther.stdout, /Decks: 1 to create of 1/);
  assert.equal(target.cards.at(-1).deckName, 'New::Deck');
  const notesBefore = target.notes.length;
  await assert.rejects(
    push(),
    error => error.code === 1 && /add --yes/.test(error.stderr)
  );
  assert.ok(!texts().some(text => text?.includes('unforeseen')));
  const pushed = await push('--yes');
  assert.match(pushed.stdout, /1 to update, 1 unchanged, 0 blocked/);
  assert.match(pushed.stdout, /still in Anki[^]*think-for-a-second\/speak/);
  assert.ok(texts().some(text => text?.includes('unforeseen')));
  assert.equal(target.notes.length, notesBefore + 1);

  // Only the lesson audio that no note uses goes away.
  const used = Object.keys(target.media).sort();
  target.media['ankiniki-old.mp3'] = '';
  target.media['mine.mp3'] = '';
  const found = await cli(['media', 'check', '--json'], targetConfig);
  assert.deepEqual(JSON.parse(found.stdout).unused, ['ankiniki-old.mp3']);
  await assert.rejects(
    cli(['media', 'clean'], targetConfig),
    error => error.code === 1 && /add --yes/.test(error.stderr)
  );
  assert.ok('ankiniki-old.mp3' in target.media);
  await cli(['media', 'clean', '--yes'], targetConfig);
  assert.deepEqual(
    Object.keys(target.media).sort(),
    [...used, 'mine.mp3'].sort()
  );

  console.log(
    'CLI exchange archive export, import preview and import passed against isolated Anki stubs: notes, card decks, models and media round-trip, export only read, a repeated import was refused as duplicates, an update changed only the differing field, undoing it put the old text back, an edited JSON export did the same, a lesson was sent, changed and sent again, and unused lesson audio was removed.'
  );
} finally {
  await new Promise(done => fakeAnki.close(done));
  await new Promise(done => emptyAnki.close(done));
  const target = resolve(scratch);
  assert.ok(target.startsWith(resolve(scratchRoot) + sep));
  rmSync(target, { recursive: true, force: true });
}
