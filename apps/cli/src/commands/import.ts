/**
 * Import command - Bulk import flashcards from various formats
 */

import { Command } from 'commander';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import csv from 'csv-parser';
import {
  ANKI_MODELS,
  CsvImportOptionsSchema,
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

type ImportFormat = 'csv' | 'json' | 'markdown';

interface ImportOptions {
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
  return 'csv';
}

export const importCommand = new Command('import')
  .description('Import flashcards from file (CSV, JSON, or Markdown)')
  .argument('<file>', 'Path to the import file')
  .option(
    '-f, --format <format>',
    'Import format: csv | json | markdown (auto-detected from extension)'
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

      await runImport(absolutePath, format, options, new AnkiClient());
    } catch (error) {
      console.error('❌ Import failed:', describeError(error));
      process.exitCode = 1;
    }
  });

function describeError(error: unknown): string {
  if (
    error instanceof Error &&
    error.name === 'ZodError' &&
    'issues' in error
  ) {
    const issues = (error as { issues: { path: unknown[]; message: string }[] })
      .issues;
    return `Invalid import options: ${issues
      .map(issue => `${issue.path.join('.') || 'options'}: ${issue.message}`)
      .join('; ')}`;
  }
  return error instanceof Error ? error.message : 'Unknown error';
}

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
