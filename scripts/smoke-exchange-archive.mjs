// Runs the built CLI's `export --format archive` against an AnkiConnect stub
// that holds the basic-archive fixture, then verifies the written zip.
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

const execute = promisify(execFile);

try {
  await new Promise(done => fakeAnki.listen(0, '127.0.0.1', done));
  const configPath = join(scratch, 'config.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      ankiConnectUrl: `http://127.0.0.1:${fakeAnki.address().port}`,
    })
  );
  const output = join(scratch, 'programming.zip');
  const cli = args =>
    execute(process.execPath, [join(root, 'apps/cli/dist/index.js'), ...args], {
      cwd: root,
      windowsHide: true,
      timeout: 15000,
      env: {
        ...process.env,
        ANKINIKI_CONFIG_PATH: configPath,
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
  await assert.rejects(
    cli(['note', 'import', output]),
    error => error.code === 1
  );

  assert.ok(
    !actions.some(a => /^(add|update|delete|store|change|create)/.test(a)),
    `Export must only read from Anki; saw ${[...new Set(actions)].join(', ')}`
  );
  console.log(
    'CLI exchange archive export and import preview passed against an isolated Anki stub: notes, card decks, models and media round-trip, applying is refused and Anki was only read.'
  );
} finally {
  await new Promise(done => fakeAnki.close(done));
  const target = resolve(scratch);
  assert.ok(target.startsWith(resolve(scratchRoot) + sep));
  rmSync(target, { recursive: true, force: true });
}
