import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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
const scratchRoot = join(root, 'temp');
mkdirSync(scratchRoot, { recursive: true });
const scratch = mkdtempSync(join(scratchRoot, 'json-smoke-'));
const records = JSON.parse(
  readFileSync(join(root, 'docs/examples/json/anki-notes.json'), 'utf8')
);
const models = new Map(
  records.map(note => [note.modelName, Object.keys(note.fields)])
);
const decks = new Set(['Programming', ...records.map(note => note.deckName)]);
const writes = [];

const fakeAnki = createServer(async (req, res) => {
  try {
    if (req.method === 'GET') {
      res.end(JSON.stringify({ status: 'unavailable' }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const { action, params } = JSON.parse(body);
    let result;
    switch (action) {
      case 'version':
        result = 6;
        break;
      case 'deckNames':
        result = [...decks];
        break;
      case 'modelNames':
        result = [...models.keys()];
        break;
      case 'modelFieldNames':
        result = models.get(params.modelName);
        break;
      case 'findNotes':
        result = records.map(note => note.noteId);
        break;
      case 'notesInfo':
        result = records.map(note => ({
          ...note,
          cards: [],
          fields: Object.fromEntries(
            Object.entries(note.fields).map(([name, value], order) => [
              name,
              { value, order },
            ])
          ),
        }));
        break;
      case 'createDeck':
        decks.add(params.deck);
        result = 123;
        break;
      case 'addNote':
        writes.push(params.note);
        result = 1800000000000 + writes.length;
        break;
      default:
        throw new Error(`Unexpected Anki action: ${action}`);
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ result, error: null }));
  } catch (error) {
    res.end(JSON.stringify({ result: null, error: String(error) }));
  }
});

const listen = server =>
  new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const close = server =>
  new Promise((resolveClose, rejectClose) =>
    server.close(error => (error ? rejectClose(error) : resolveClose()))
  );
const execute = promisify(execFile);
// Export and import talk to AnkiConnect only. The configured ML service URL
// points at a tripwire: any health check or generation request is recorded.
const mlRequests = [];
const mlTripwire = createServer((req, res) => {
  mlRequests.push(`${req.method} ${req.url}`);
  res.statusCode = 503;
  res.end();
});

function assertMlUnused() {
  assert.deepEqual(mlRequests, [], 'CLI contacted the ML service');
}

try {
  await listen(fakeAnki);
  await listen(mlTripwire);
  const mlUrl = `http://127.0.0.1:${mlTripwire.address().port}`;
  const configPath = join(scratch, 'config.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      ankiConnectUrl: `http://127.0.0.1:${fakeAnki.address().port}`,
      mlServiceUrl: mlUrl,
    })
  );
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
  const output = join(scratch, 'export.json');
  await cli(['export', 'Programming', output, '--format', 'json']);
  const exported = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(exported.length, records.length);
  records.forEach((note, index) =>
    assert.deepEqual(exported[index].fields, note.fields)
  );

  const preview = await cli(['note', 'import', output, '--preview']);
  assert.match(preview.stdout, /Code:/);
  assert.match(preview.stdout, /Source:/);
  assert.equal(writes.length, 0);
  assertMlUnused();

  await cli(['note', 'import', output, '--deck-name', 'Programming Copy']);
  assert.equal(writes.length, records.length);
  records.forEach((note, index) => {
    assert.deepEqual(writes[index], {
      deckName: 'Programming Copy',
      modelName: note.modelName,
      fields: note.fields,
      tags: note.tags,
    });
  });
  assertMlUnused();

  models.clear();
  await assert.rejects(
    cli(['note', 'import', output]),
    error => error.code === 1
  );
  assert.equal(writes.length, records.length);
  assertMlUnused();
  console.log(
    'CLI JSON export, preview, import and failure handling passed against an isolated Anki stub without contacting the ML service.'
  );
} finally {
  await close(fakeAnki);
  await close(mlTripwire);
  const target = resolve(scratch);
  assert.ok(target.startsWith(resolve(scratchRoot) + sep));
  rmSync(target, { recursive: true, force: true });
}
