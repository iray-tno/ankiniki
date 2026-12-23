// Helper for docs/developer/manual-anki-check.md. Never contacts Anki.
// Run with tsx: it reads the archive code from the TypeScript source.
//   make <dir>             writes seed, conflict, update and extra.zip
//   compare <a.zip> <b.zip> compares contents; IDs and creation data may differ
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import JSZip from 'jszip';
import {
  buildExchangeArchiveFiles,
  readExchangeArchiveFiles,
} from '../packages/shared/src/anki-exchange-archive.ts';

const fixtureDir = new URL(
  '../docs/examples/exchange/basic-archive/',
  import.meta.url
);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** The public fixture under names that a new Anki profile does not have. */
function seed() {
  const { mediaFiles, ...input } = JSON.parse(
    readFileSync(new URL('input.json', fixtureDir), 'utf8')
  );
  const rename = name => `Ankiniki Check ${name}`;
  input.source.decks = ['Ankiniki Check'];
  input.models.forEach(model => (model.name = rename(model.name)));
  input.notes.forEach(note => (note.modelName = rename(note.modelName)));
  input.cards.forEach(card => {
    card.deckName = card.deckName
      .replace('Programming::', 'Ankiniki Check::')
      .replace('Review::', 'Ankiniki Check Review::');
  });
  const media = Object.entries(mediaFiles).map(([name, path]) => ({
    name,
    bytes: new Uint8Array(readFileSync(new URL(path, fixtureDir))),
  }));
  return { ...input, media };
}

async function write(path, input) {
  const zip = new JSZip();
  for (const [name, bytes] of buildExchangeArchiveFiles(input, sha256)) {
    zip.file(name, bytes, { createFolders: false });
  }
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
  console.log(`Wrote ${path}`);
}

async function make(dir) {
  mkdirSync(dir, { recursive: true });
  await write(join(dir, 'seed.zip'), seed());

  const conflict = seed();
  conflict.models[0].css += '\n/* changed */';
  const image = conflict.media.find(file => file.name === 'diagram.svg');
  image.bytes = new Uint8Array([
    ...image.bytes,
    ...Buffer.from('<!-- changed -->\n'),
  ]);
  await write(join(dir, 'conflict.zip'), conflict);

  const update = seed();
  update.createdAt = new Date().toISOString();
  update.notes[0].fields.Back = '<p>更新した裏面</p>';
  update.notes[0].tags.push('updated');
  await write(join(dir, 'update.zip'), update);

  const extra = seed();
  for (const note of extra.notes) {
    const { fields } = extra.models.find(m => m.name === note.modelName);
    note.fields[fields[0]] = `追加：${note.fields[fields[0]]}`;
  }
  await write(join(dir, 'extra.zip'), extra);
}

async function load(path) {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const files = new Map();
  for (const entry of Object.values(zip.files)) {
    if (!entry.dir) {
      files.set(entry.name, await entry.async('uint8array'));
    }
  }
  const archive = readExchangeArchiveFiles(files, sha256);
  const byName = (a, b) => (a.name < b.name ? -1 : 1);
  return {
    'Note types': [...archive.models].sort(byName),
    Media: archive.media
      .map(({ name, sha256 }) => ({ name, sha256 }))
      .sort(byName),
    // IDs differ between collections but keep the order notes were added in.
    // Anki does not keep the order of tags.
    Notes: [...archive.notes]
      .sort((a, b) => a.noteId - b.noteId)
      .map(note => ({
        modelName: note.modelName,
        tags: [...note.tags].sort(),
        fields: note.fields,
        cards: archive.cards
          .filter(card => card.noteId === note.noteId)
          .sort((a, b) => a.ord - b.ord)
          .map(({ ord, deckName }) => ({ ord, deckName })),
      })),
  };
}

async function compare(first, second) {
  const [a, b] = [await load(first), await load(second)];
  for (const [part, items] of Object.entries(a)) {
    const others = b[part];
    let differences = 0;
    for (let i = 0; i < Math.max(items.length, others.length); i++) {
      if (!isDeepStrictEqual(items[i], others[i])) {
        differences++;
        console.log(`${part} #${i + 1} differs:`);
        console.log(`  1: ${JSON.stringify(items[i])}`);
        console.log(`  2: ${JSON.stringify(others[i])}`);
      }
    }
    console.log(
      differences === 0
        ? `OK ${part}: ${items.length} identical`
        : `NG ${part}: ${differences} different`
    );
    if (differences > 0) {
      process.exitCode = 1;
    }
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === 'make' && args.length === 1) {
  await make(args[0]);
} else if (command === 'compare' && args.length === 2) {
  await compare(...args);
} else {
  console.error('Usage: make <dir> | compare <a.zip> <b.zip>');
  process.exitCode = 1;
}
