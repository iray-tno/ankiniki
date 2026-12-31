/**
 * Import command - Bulk import flashcards from various formats
 */

import { Command } from 'commander';
import { createHash } from 'crypto';
import fs from 'fs';
import JSZip from 'jszip';
import path from 'path';
import { Readable } from 'stream';
import csv from 'csv-parser';
import {
  ANKI_MODELS,
  CsvImportOptionsSchema,
  ExchangeArchiveError,
  applyExchangeArchiveImport,
  applyExchangeArchiveUpdate,
  applyNoteEntries,
  createUpdateRecord,
  decksOfNotes,
  parseNoteEntries,
  planExchangeArchiveImport,
  planExchangeArchiveUpdate,
  planNoteEntries,
  readExchangeArchiveFiles,
  type BackupTarget,
  type EntryBlockReason,
  type ExchangeApplyTarget,
  type ExchangeArchive,
  type ExchangeImportPlan,
  type ExchangeImportResult,
  type ExchangeImportTarget,
  type ExchangeUpdatePlan,
  type ExchangeUpdatePlanTarget,
  type ExchangeUpdateResult,
  type ExchangeUpdateTarget,
  type NoteEntryPlan,
  type NoteUpdate,
  type NoteUpdatePlanTarget,
  type NoteUpdateTarget,
  type RecordableUpdate,
  type UpdateBlockReason,
  JsonImportOptionsSchema,
  MarkdownImportOptionsSchema,
  createImportNotes,
  parseMarkdownCards,
  processJsonCards,
  processRows,
  validateCards,
  validateImportCards,
  type CsvRow,
  type ImportNoteTarget,
  type ImportSource,
  type JsonCard,
  type JsonImportFormat,
  type ProcessedCard,
} from '@ankiniki/shared';
import { AnkiClient } from '../anki-client';
import { backUpDecks, missingCardsWarning } from '../backup';
import { askInTerminal, describeError, excerpts } from '../terminal';
import { saveUpdateRecord } from '../update-records';

type ImportFormat = 'csv' | 'json' | 'markdown' | 'archive';

interface ImportOptions {
  update?: boolean;
  overwriteNewer?: boolean;
  yes?: boolean;
  backup?: string;
  format?: ImportFormat;
  delimiter?: string;
  deck?: string;
  deckName?: string;
  model?: string;
  tags?: string;
  preview?: boolean;
  dryRun?: boolean;
  mapping?: string;
}

function detectFormat(filePath: string): ImportFormat {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.json') {
    return 'json';
  }
  if (ext === '.md' || ext === '.markdown') {
    return 'markdown';
  }
  if (ext === '.zip') {
    return 'archive';
  }
  return 'csv';
}

export const importCommand = new Command('import')
  .description(
    'Import flashcards from file (CSV, JSON, Markdown) or an exchange archive (.zip)'
  )
  .argument('<file>', 'Path to the import file')
  .option(
    '-f, --format <format>',
    'Import format: csv | json | markdown | archive (auto-detected from extension)'
  )
  .option('-d, --delimiter <delimiter>', 'CSV delimiter', ',')
  .option('--deck <deck>', 'Default deck name')
  .option('--model <model>', 'Default card model', ANKI_MODELS.BASIC)
  .option('--tags <tags>', 'Default tags (comma-separated)')
  .option('-p, --preview', 'Preview import without creating cards')
  .option('--dry-run', "Dry run - validate but don't create cards")
  .option('--mapping <mapping>', 'Custom column mapping for CSV (JSON string)')
  .option(
    '--deck-name <deckName>',
    'Override deck for all cards — takes priority over deckName in the file'
  )
  .option(
    '--update',
    'Archives and JSON exports: update notes that already exist, and create the rest'
  )
  .option(
    '--overwrite-newer',
    'With --update, archives only: also overwrite notes edited in Anki after the archive was created'
  )
  .option('-y, --yes', 'With --update: skip the confirmation prompt')
  .option(
    '--backup <folder>',
    'With --update: first save the decks of the changed notes, with scheduling, as .apkg files'
  )
  .action(async (filePath: string, options: ImportOptions) => {
    try {
      if (!fs.existsSync(filePath)) {
        console.error(`❌ File not found: ${filePath}`);
        process.exitCode = 1;
        return;
      }
      const absolutePath = path.resolve(filePath);
      const format: ImportFormat = options.format ?? detectFormat(absolutePath);

      console.log(`📁 Importing from: ${absolutePath}`);
      console.log(`📄 Format: ${format}`);

      if (
        !options.update &&
        (options.overwriteNewer || options.yes || options.backup)
      ) {
        console.error(
          '❌ --overwrite-newer, --yes and --backup need --update.'
        );
        process.exitCode = 1;
        return;
      }
      if (options.update && format !== 'archive' && format !== 'json') {
        console.error(
          '❌ --update applies to exchange archives (.zip) and JSON exports only.'
        );
        process.exitCode = 1;
        return;
      }
      if (options.update && format === 'json') {
        await runJsonUpdate(absolutePath, options, new AnkiClient());
        return;
      }
      if (format === 'archive') {
        await runArchiveImport(absolutePath, options, new AnkiClient());
        return;
      }
      await runImport(absolutePath, format, options, new AnkiClient());
    } catch (error) {
      console.error('❌ Import failed:', describeError(error));
      process.exitCode = 1;
    }
  });

function parseTags(tags: string | undefined): string[] {
  return tags ? tags.split(',').map(t => t.trim()) : [];
}

function parseCsvContent(
  content: string,
  delimiter: string
): Promise<CsvRow[]> {
  return new Promise((resolve, reject) => {
    const rows: CsvRow[] = [];
    Readable.from([content])
      .pipe(csv({ separator: delimiter }))
      .on('data', (row: CsvRow) => rows.push(row))
      .on('end', () => resolve(rows))
      .on('error', reject);
  });
}

interface ParsedImport {
  cards: ProcessedCard[];
  source: ImportSource;
  totalRows?: number;
  detectedColumns?: string[];
}

async function parseImportFile(
  filePath: string,
  format: ImportFormat,
  options: ImportOptions,
  dryRun: boolean
): Promise<ParsedImport> {
  const content = fs.readFileSync(filePath, 'utf-8');
  const common = {
    defaultDeck: options.deck,
    defaultModel: options.model || ANKI_MODELS.BASIC,
    defaultTags: parseTags(options.tags),
    dryRun,
  };
  switch (format) {
    case 'csv': {
      console.log(`📊 Importing CSV file...`);
      let columnMapping = {
        front: 'Front',
        back: 'Back',
        deck: 'Deck',
        tags: 'Tags',
        model: 'Model',
        difficulty: 'Difficulty',
      };
      if (options.mapping) {
        let customMapping: unknown;
        try {
          customMapping = JSON.parse(options.mapping);
        } catch {
          throw new Error('Invalid mapping JSON');
        }
        columnMapping = { ...columnMapping, ...(customMapping as object) };
      }
      const csvOptions = CsvImportOptionsSchema.parse({
        ...common,
        delimiter: options.delimiter || ',',
        columnMapping,
      });
      const rows = await parseCsvContent(content, csvOptions.delimiter);
      return {
        cards: processRows(rows, csvOptions),
        source: 'csv',
        totalRows: rows.length,
        detectedColumns: rows.length > 0 ? Object.keys(rows[0]) : [],
      };
    }
    case 'json': {
      console.log(`📋 Importing JSON file...`);
      const jsonOptions = JsonImportOptionsSchema.parse({
        ...common,
        validate: true,
        deckOverride: options.deckName,
      });
      let data: JsonImportFormat | JsonCard[];
      try {
        data = JSON.parse(content);
      } catch {
        throw new Error('Invalid JSON format in import file');
      }
      return { cards: processJsonCards(data, jsonOptions), source: 'json' };
    }
    case 'markdown': {
      console.log(`📝 Importing Markdown file...`);
      const mdOptions = MarkdownImportOptionsSchema.parse(common);
      return {
        cards: parseMarkdownCards(content, mdOptions),
        source: 'markdown',
      };
    }
    default:
      throw new Error(`Unsupported format: ${String(format)}`);
  }
}

/**
 * Parses, validates and (unless previewing) writes notes directly through
 * AnkiConnect. Native-field JSON records are checked against existing models
 * in both preview and apply; nothing is written in preview or dry-run mode.
 */
export async function runImport(
  filePath: string,
  format: ImportFormat,
  options: ImportOptions,
  target: ImportNoteTarget
): Promise<void> {
  const dryRun = Boolean(options.preview || options.dryRun);
  const parsed = await parseImportFile(filePath, format, options, dryRun);
  const { valid, errors } =
    format === 'json'
      ? await validateImportCards(parsed.cards, target)
      : validateCards(parsed.cards);

  console.log(`🚀 ${dryRun ? 'Previewing' : 'Importing'}...`);
  if (dryRun) {
    const data: ImportPreviewData = {
      totalRows: parsed.totalRows,
      totalCards: parsed.cards.length,
      validCards: valid.length,
      invalidCards: errors.length,
      detectedColumns: parsed.detectedColumns,
      sampleCards: valid.slice(0, 10),
      errors,
    };
    if (format === 'csv') {
      displayPreview(data);
    } else {
      displayJsonPreview(data);
    }
    if (errors.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  const { results, successfulCards, failedCards } = await createImportNotes(
    valid,
    parsed.source,
    target
  );
  const data: ImportResultData = {
    totalRows: parsed.totalRows,
    totalCards: parsed.cards.length,
    successfulCards,
    failedCards: failedCards + errors.length,
    results: [...results, ...errors],
  };
  if (format === 'csv') {
    displayImportResults(data);
  } else {
    displayJsonImportResults(data);
  }
  if (data.failedCards > 0) {
    process.exitCode = 1;
  }
}

// ── Exchange archive ────────────────────────────────────────────────────────

const sha256Hex = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

/** Archives larger than this are refused before unzipping. */
export const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;

/** Reads and verifies an exchange archive zip (folder entries are ignored). */
export async function readExchangeArchiveZip(
  filePath: string
): Promise<ExchangeArchive> {
  const size = fs.statSync(filePath).size;
  if (size > MAX_ARCHIVE_BYTES) {
    throw new ExchangeArchiveError(
      `Archive is ${size} bytes; the limit is ${MAX_ARCHIVE_BYTES}`
    );
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(fs.readFileSync(filePath));
  } catch (error) {
    throw new ExchangeArchiveError(
      `Not a readable zip file: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const files = new Map<string, Uint8Array>();
  for (const entry of Object.values(zip.files)) {
    if (!entry.dir) {
      files.set(entry.name, await entry.async('uint8array'));
    }
  }
  return readExchangeArchiveFiles(files, sha256Hex);
}

/**
 * Plans an exchange archive import and, unless previewing, applies it. Nothing
 * is written when the plan has conflicts or blocked notes.
 */
export async function runArchiveImport(
  filePath: string,
  options: ImportOptions,
  target: ExchangeImportTarget &
    ExchangeApplyTarget &
    ExchangeUpdatePlanTarget &
    ExchangeUpdateTarget &
    BackupTarget,
  confirm: (message: string) => Promise<boolean> = askInTerminal
): Promise<void> {
  if (options.deck || options.deckName || options.tags || options.mapping) {
    console.error(
      '❌ --deck, --deck-name, --tags and --mapping do not apply to exchange archives; cards keep their own decks.'
    );
    process.exitCode = 1;
    return;
  }
  const previewOnly = Boolean(options.preview || options.dryRun);

  const archive = await readExchangeArchiveZip(filePath);
  const { manifest } = archive;
  console.log(
    `📦 ${manifest.format} v${manifest.formatVersion}, created ${manifest.createdAt} by ${manifest.generator.name} ${manifest.generator.version} from ${manifest.source.decks.join(', ')}`
  );
  console.log(
    previewOnly
      ? '🚀 Previewing (nothing is written to Anki)...'
      : '🚀 Planning the import...'
  );
  if (options.update) {
    await runArchiveUpdate(
      archive,
      path.basename(filePath),
      options,
      previewOnly,
      target,
      confirm
    );
    return;
  }
  const plan = await planExchangeArchiveImport(archive, target, sha256Hex);
  displayArchivePlan(plan);
  if (!plan.canApply) {
    console.log(
      previewOnly
        ? '\n⚠️  Resolve the conflicts above before the import can be applied.'
        : '\n⚠️  Nothing was written. Resolve the conflicts above and import again.'
    );
    process.exitCode = 1;
    return;
  }
  if (previewOnly) {
    console.log('\n✅ No conflicts. Run without --preview to import.');
    return;
  }

  console.log('\n✍️  Writing to Anki...');
  const result = await applyExchangeArchiveImport(archive, plan, target);
  displayArchiveResult(result);
  if (result.failure) {
    process.exitCode = 1;
  }
}

type UpdateOptions = Pick<ImportOptions, 'yes' | 'backup'>;

/**
 * Everything that comes before existing notes are changed: asking, backing up
 * their decks if wanted, and recording the old text for an undo. Returns
 * undefined, having said why, when nothing may be written.
 */
async function prepareUpdates(
  updates: RecordableUpdate[],
  source: string,
  options: UpdateOptions,
  target: BackupTarget,
  confirm: (message: string) => Promise<boolean>
): Promise<{ recordId?: string } | undefined> {
  const count = updates.length;
  if (count === 0) {
    return {};
  }
  if (!options.yes) {
    const question = `Change ${count} existing note${count === 1 ? '' : 's'}? ${options.backup ? 'Their decks are backed up first' : 'note undo can put the replaced text back'}`;
    if (!(await confirm(question))) {
      console.log('\nCancelled. Nothing was written.');
      return undefined;
    }
  }
  if (options.backup) {
    console.log('\n💾 Backing up...');
    try {
      const decks = await decksOfNotes(
        updates.map(update => update.targetNoteId),
        target
      );
      for (const backup of await backUpDecks(decks, options.backup, target)) {
        console.log(`  ${backup.deck} → ${backup.path}`);
        if (backup.missingCards > 0) {
          console.log(`  ⚠️  ${missingCardsWarning(backup)}`);
        }
      }
    } catch (error) {
      console.error(
        `❌ The backup failed, so no note was changed: ${describeError(error)}`
      );
      process.exitCode = 1;
      return undefined;
    }
  }
  try {
    return { recordId: saveUpdateRecord(createUpdateRecord(updates, source)) };
  } catch (error) {
    console.error(
      `❌ The old text could not be saved for an undo, so no note was changed: ${describeError(error)}`
    );
    process.exitCode = 1;
    return undefined;
  }
}

const sayHowToUndo = (recordId: string | undefined) => {
  if (recordId) {
    console.log(`   To put the old text back: ankiniki note undo ${recordId}`);
  }
};

/**
 * Updates existing notes from an archive and creates the rest, after showing
 * the changes and asking for those that replace something.
 */
export async function runArchiveUpdate(
  archive: ExchangeArchive,
  source: string,
  options: Pick<ImportOptions, 'overwriteNewer' | 'yes' | 'backup'>,
  previewOnly: boolean,
  target: ExchangeUpdatePlanTarget & ExchangeUpdateTarget & BackupTarget,
  confirm: (message: string) => Promise<boolean>
): Promise<void> {
  const plan = await planExchangeArchiveUpdate(archive, target, sha256Hex, {
    overwriteNewer: options.overwriteNewer,
  });
  displayUpdatePlan(plan);
  if (!plan.canApply) {
    console.log(
      previewOnly
        ? '\n⚠️  Resolve the conflicts above before the update can be applied.'
        : '\n⚠️  Nothing was written. Resolve the conflicts above and try again.'
    );
    process.exitCode = 1;
    return;
  }
  const updates = plan.updates.length;
  const { modelsToCreate, mediaToStore, decksToCreate, notesToCreate } =
    plan.create.summary;
  if (
    updates + modelsToCreate + mediaToStore + decksToCreate + notesToCreate ===
    0
  ) {
    console.log('\n✅ Nothing to write: Anki already has all of this.');
    return;
  }
  if (previewOnly) {
    console.log('\n✅ No conflicts. Run without --preview to update.');
    return;
  }
  const ready = await prepareUpdates(
    plan.updates,
    source,
    options,
    target,
    confirm
  );
  if (!ready) {
    return;
  }

  console.log('\n✍️  Writing to Anki...');
  const result = await applyExchangeArchiveUpdate(archive, plan, target);
  console.log(`  Updated ${result.notesUpdated.length} note(s)`);
  displayArchiveResult(result);
  sayHowToUndo(ready.recordId);
  if (result.failure) {
    process.exitCode = 1;
  }
}

const BLOCK_REASONS: Record<UpdateBlockReason, string> = {
  'model-conflict': 'its model conflicts',
  'duplicate-or-empty': 'Anki reports a duplicate or empty first field',
  ambiguous: 'more than one note could be the same note',
  'newer-in-anki':
    'edited in Anki after the archive was created (--overwrite-newer replaces it)',
  'age-unknown':
    'AnkiConnect does not say when it was edited (--overwrite-newer replaces it)',
};

function displayFieldChanges(fields: NoteUpdate['fields']): void {
  for (const { name, before, after } of fields) {
    const [old, replacement] = excerpts(before, after);
    console.log(
      `       ${name}:\n         - ${old}\n         + ${replacement}`
    );
  }
}

function displayUpdatePlan(plan: ExchangeUpdatePlan): void {
  displayArchivePlan(plan.create);
  console.log(
    `\n  Existing notes: ${plan.updates.length} to update, ${plan.unchanged.length} unchanged, ${plan.blocked.length} blocked`
  );
  for (const update of plan.updates) {
    console.log(
      `    ✏️  note ${update.noteId} → ${update.targetNoteId} in Anki (same ${update.matchedBy === 'id' ? 'note ID' : 'first field'})`
    );
    displayFieldChanges(update.fields);
    if (update.tagsToAdd.length > 0) {
      console.log(`       tags: + ${update.tagsToAdd.join(', ')}`);
    }
  }
  for (const { noteId, reason } of plan.blocked) {
    console.log(`    ❌ note ${noteId}: ${BLOCK_REASONS[reason]}`);
  }
}

// ── Edited JSON export ──────────────────────────────────────────────────────

const ENTRY_BLOCK_REASONS: Record<EntryBlockReason, string> = {
  'repeated-id': 'the file has this note more than once',
  missing:
    'no longer in Anki. Remove the entry, or its noteId to add it as a new note',
  'other-model': 'this note has another model in Anki',
  'unknown-field': 'the note does not have these fields',
  'empty-first-field': 'the first field cannot be empty',
  'no-model': 'the model does not exist in Anki',
  'field-mismatch': 'a new note needs exactly the fields of its model',
  'repeated-entry': 'the first field is the same as in an earlier new entry',
  'duplicate-or-empty':
    'Anki reports a duplicate or empty first field. If it was added before, export again to get its noteId',
};

/** IDs listed before the rest is only counted. */
const LISTED_IDS = 10;

/**
 * Brings Anki in line with an edited JSON export: changes the notes whose ID
 * the file has, and adds the entries without one.
 */
export async function runJsonUpdate(
  filePath: string,
  options: ImportOptions,
  target: NoteUpdatePlanTarget & NoteUpdateTarget & BackupTarget,
  confirm: (message: string) => Promise<boolean> = askInTerminal
): Promise<void> {
  if (options.overwriteNewer) {
    throw new Error(
      '--overwrite-newer applies to exchange archives only: a JSON export does not say when it was made.'
    );
  }
  if (options.deck || options.deckName || options.tags || options.mapping) {
    throw new Error(
      '--deck, --deck-name, --tags and --mapping do not apply to --update.'
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    throw new Error('Invalid JSON format in import file');
  }
  const previewOnly = Boolean(options.preview || options.dryRun);
  const plan = await planNoteEntries(parseNoteEntries(data), target);
  displayEntryPlan(plan);
  if (!plan.canApply) {
    console.log(
      previewOnly
        ? '\n⚠️  Resolve the entries above before the update can be applied.'
        : '\n⚠️  Nothing was written. Resolve the entries above and try again.'
    );
    process.exitCode = 1;
    return;
  }
  if (plan.updates.length + plan.creates.length === 0) {
    console.log('\n✅ Nothing to write: Anki already has all of this.');
    return;
  }
  if (previewOnly) {
    console.log('\n✅ Run without --preview to update.');
    return;
  }
  const ready = await prepareUpdates(
    plan.updates,
    path.basename(filePath),
    options,
    target,
    confirm
  );
  if (!ready) {
    return;
  }

  console.log('\n✍️  Writing to Anki...');
  const { updated, created, failure } = await applyNoteEntries(plan, target);
  console.log(
    `  Updated ${updated.length} note(s), added ${created.length} note(s)`
  );
  if (failure) {
    console.error(`\n❌ Update stopped at ${failure.item}: ${failure.message}`);
    console.error(
      '   Everything counted above was written and is not rolled back.'
    );
    process.exitCode = 1;
  } else {
    console.log('\n✅ Update complete.');
  }
  if (created.length > 0) {
    console.log(
      '   Export again before the next update, so that the new notes have their noteId.'
    );
  }
  sayHowToUndo(ready.recordId);
}

function displayEntryPlan(plan: NoteEntryPlan): void {
  console.log(
    `\n📋 Update plan: ${plan.updates.length} to update, ${plan.creates.length} to add, ${plan.unchanged.length} unchanged, ${plan.blocked.length} blocked`
  );
  for (const update of plan.updates) {
    console.log(`    ✏️  note ${update.targetNoteId}`);
    displayFieldChanges(update.fields);
    if (update.tagsToRemove.length > 0) {
      console.log(`       tags: - ${update.tagsToRemove.join(', ')}`);
    }
    if (update.tagsToAdd.length > 0) {
      console.log(`       tags: + ${update.tagsToAdd.join(', ')}`);
    }
  }
  for (const { entry, record } of plan.creates) {
    const isNew = plan.decksToCreate.includes(record.deckName);
    console.log(
      `    ➕ entry ${entry} → ${record.deckName}${isNew ? ' (new deck)' : ''}: ${excerpts('', Object.values(record.fields)[0])[1]}`
    );
  }
  for (const { entry, noteId, reason, detail } of plan.blocked) {
    console.log(
      `    ❌ entry ${entry}${noteId === undefined ? '' : ` (note ${noteId})`}: ${ENTRY_BLOCK_REASONS[reason]}${detail ? ` (${detail})` : ''}`
    );
  }
  const others = plan.notInFile;
  if (others.length > 0) {
    const rest = others.length - LISTED_IDS;
    console.log(
      `  ℹ️  ${others.length} note(s) in these decks are not in the file and stay as they are: ${others.slice(0, LISTED_IDS).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`
    );
  }
}

function displayArchivePlan(plan: ExchangeImportPlan): void {
  const s = plan.summary;
  console.log('\n📋 Import plan:');
  console.log(
    `  Models: ${s.modelsToCreate} to create, ${plan.models.length - s.modelsToCreate - s.modelConflicts} identical, ${s.modelConflicts} conflicting`
  );
  for (const model of plan.models) {
    if (model.action === 'conflict') {
      console.log(`    ❌ ${model.name}: ${model.differences.join('; ')}`);
    } else if (model.action === 'create') {
      console.log(`    ➕ ${model.name}`);
    }
  }
  console.log(
    `  Media: ${s.mediaToStore} to store, ${s.mediaIdentical} already identical, ${s.mediaConflicts} conflicting`
  );
  plan.media
    .filter(m => m.action === 'conflict')
    .forEach(m =>
      console.log(`    ❌ ${m.name}: a different file with this name exists`)
    );
  console.log(`  Decks: ${s.decksToCreate} to create of ${plan.decks.length}`);
  plan.decks
    .filter(d => d.action === 'create')
    .forEach(d => console.log(`    ➕ ${d.name}`));
  console.log(
    `  Notes: ${s.notesToCreate} to create as new notes, ${s.cardMoves} card${s.cardMoves === 1 ? '' : 's'} to move to another deck, ${s.notesBlocked} blocked`
  );
  for (const note of plan.notes) {
    if (note.action === 'blocked') {
      const reason =
        note.reason === 'model-conflict'
          ? 'its model conflicts'
          : 'Anki reports a duplicate or empty first field';
      console.log(`    ❌ note ${note.noteId}: ${reason}`);
    }
  }
  console.log(
    '\n  Not imported: scheduling, review history, note GUIDs, deck options'
  );
}

function displayArchiveResult(
  result: ExchangeImportResult | ExchangeUpdateResult
): void {
  console.log(
    `  Created ${result.modelsCreated.length} model(s) and ${result.decksCreated.length} deck(s), stored ${result.mediaStored.length} media file(s)`
  );
  console.log(
    `  Added ${result.notesAdded.length} note(s), moved ${result.cardsMoved} card(s) to their decks`
  );
  for (const warning of result.warnings) {
    console.log(`  ⚠️  ${warning}`);
  }
  if (result.failure) {
    const { step, item, message } = result.failure;
    const at = ['note', 'move', 'update'].includes(step)
      ? item
      : `${step} "${item}"`;
    console.error(`\n❌ Import stopped at ${at}: ${message}`);
    console.error(
      '   Everything counted above was written and is not rolled back.'
    );
  } else {
    console.log('\n✅ Import complete.');
  }
}

interface ImportPreviewData {
  totalRows?: number;
  totalCards?: number;
  validCards: number;
  invalidCards: number;
  detectedColumns?: string[];
  sampleCards?: Array<{
    front: string;
    back: string;
    deck: string;
    tags?: string[];
    fields?: Record<string, string>;
  }>;
  errors?: Array<{ rowNumber: number; error?: string }>;
}

interface ImportResultData {
  totalRows?: number;
  totalCards?: number;
  successfulCards: number;
  failedCards: number;
  results?: Array<{ success?: boolean; rowNumber?: number; error?: string }>;
}

// ─── Display helpers ──────────────────────────────────────────────────────────

function displaySamples(
  cards: NonNullable<ImportPreviewData['sampleCards']>
): void {
  console.log('\n📝 Sample cards:');
  cards.slice(0, 3).forEach((card, i) => {
    if (card.fields) {
      console.log(`\n${i + 1}. Anki note fields:`);
      for (const [name, value] of Object.entries(card.fields)) {
        console.log(
          `   ${name}: ${value.substring(0, 60)}${value.length > 60 ? '...' : ''}`
        );
      }
    } else {
      console.log(
        `\n${i + 1}. Front: ${card.front.substring(0, 60)}${card.front.length > 60 ? '...' : ''}`
      );
      console.log(
        `   Back:  ${card.back.substring(0, 60)}${card.back.length > 60 ? '...' : ''}`
      );
    }
    console.log(`   Deck:  ${card.deck}`);
    if (card.tags?.length) {
      console.log(`   Tags:  ${card.tags.join(', ')}`);
    }
  });
}

function displayPreview(data: ImportPreviewData): void {
  console.log('\n📋 Import Preview:');
  console.log(`📁 Total rows: ${data.totalRows ?? data.totalCards}`);
  console.log(`✅ Valid cards: ${data.validCards}`);
  console.log(`❌ Invalid cards: ${data.invalidCards}`);

  if (data.detectedColumns) {
    console.log(`\n🔍 Detected columns: ${data.detectedColumns.join(', ')}`);
  }

  if (data.sampleCards && data.sampleCards.length > 0) {
    displaySamples(data.sampleCards);
  }

  if (data.errors && data.errors.length > 0) {
    console.log('\n❌ Validation errors:');
    data.errors
      .slice(0, 3)
      .forEach(e => console.log(`   Row ${e.rowNumber}: ${e.error}`));
  }

  console.log('\n💡 Remove --preview to proceed with import');
}

function displayJsonPreview(data: ImportPreviewData): void {
  console.log('\n📋 Import Preview:');
  console.log(`📁 Total cards: ${data.totalCards}`);
  console.log(`✅ Valid cards: ${data.validCards}`);
  console.log(`❌ Invalid cards: ${data.invalidCards}`);

  if (data.sampleCards && data.sampleCards.length > 0) {
    displaySamples(data.sampleCards);
  }

  if (data.errors && data.errors.length > 0) {
    console.log('\n❌ Validation errors:');
    data.errors
      .slice(0, 3)
      .forEach(e => console.log(`   Card ${e.rowNumber}: ${e.error}`));
  }

  console.log('\n💡 Remove --preview to proceed with import');
}

function displayImportResults(data: ImportResultData): void {
  console.log('\n✅ Import Complete!');
  console.log(`📊 Total processed: ${data.totalRows ?? data.totalCards}`);
  console.log(`✅ Imported: ${data.successfulCards}`);
  console.log(`❌ Failed:   ${data.failedCards}`);

  const failures = data.results?.filter(r => !r.success) ?? [];
  if (failures.length > 0) {
    console.log('\n❌ Failures:');
    failures
      .slice(0, 5)
      .forEach(f => console.log(`   Row ${f.rowNumber}: ${f.error}`));
    if (failures.length > 5) {
      console.log(`   ... and ${failures.length - 5} more`);
    }
  }

  console.log('\n🎉 Done!');
}

function displayJsonImportResults(data: ImportResultData): void {
  console.log('\n✅ Import Complete!');
  console.log(`📊 Total processed: ${data.totalCards}`);
  console.log(`✅ Imported: ${data.successfulCards}`);
  console.log(`❌ Failed:   ${data.failedCards}`);

  const failures = data.results?.filter(r => !r.success) ?? [];
  if (failures.length > 0) {
    console.log('\n❌ Failures:');
    failures
      .slice(0, 5)
      .forEach(f => console.log(`   Card ${f.rowNumber}: ${f.error}`));
    if (failures.length > 5) {
      console.log(`   ... and ${failures.length - 5} more`);
    }
  }

  console.log('\n🎉 Done!');
}

// ─── Mapping subcommand ───────────────────────────────────────────────────────

export const mappingCommand = new Command('mapping')
  .description('Show import format examples')
  .action(() => {
    console.log('📊 Import Format Examples:\n');

    console.log('CSV (standard):');
    console.log('  Front,Back,Deck,Tags,Model');
    console.log('  "What is React?","JS library","React","react","Basic"\n');

    console.log('CSV (custom mapping):');
    console.log('  Question,Answer,Subject');
    console.log(
      '  CLI: --mapping \'{"front":"Question","back":"Answer","deck":"Subject"}\'\n'
    );

    console.log('JSON:');
    console.log(
      '  [{"front":"What is a closure?","back":"...","deck":"JS","tags":["js"]}]\n'
    );

    console.log('Markdown (cards.md):');
    console.log('  ---');
    console.log('  deck: Programming::JavaScript');
    console.log('  tags: [javascript, closures]');
    console.log('  ---');
    console.log('');
    console.log('  ## Card 1');
    console.log('  **Front:** What is a closure?');
    console.log('  **Back:** A function that captures its enclosing scope.\n');

    console.log(
      '  CLI: ankiniki note import cards.md  (format auto-detected from .md extension)'
    );
  });

importCommand.addCommand(mappingCommand);
