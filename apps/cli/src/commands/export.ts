/**
 * Export command - Export notes from Anki to .apkg, CSV, or JSON
 */

import { Command } from 'commander';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import JSZip from 'jszip';
import ora from 'ora';
import {
  cardsMissingFromPackage,
  deckFileName,
  deckSearch,
  ANKI_MESSAGES,
  APP_CONFIG,
  buildExchangeArchiveFiles,
  collectExchangeArchiveInput,
  ExchangeArchiveError,
  serializeAnkiNotes,
  type NoteInfo,
} from '@ankiniki/shared';
import { AnkiClient } from '../anki-client';
import { missingCardsWarning } from '../backup';

type Format = 'apkg' | 'csv' | 'json' | 'archive';

const FORMATS: Format[] = ['apkg', 'csv', 'json', 'archive'];
const EXTENSIONS: Record<Format, string> = {
  apkg: 'apkg',
  csv: 'csv',
  json: 'json',
  archive: 'zip',
};

export const sha256Hex = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

/** Zips archive files with a fixed timestamp so equal content gives equal bytes. */
export async function zipArchiveFiles(
  files: Map<string, Uint8Array>,
  createdAt: string
): Promise<Buffer> {
  const zip = new JSZip();
  const date = new Date(createdAt);
  for (const [name, bytes] of files) {
    zip.file(name, bytes, { date, binary: true, createFolders: false });
  }
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
}

const DEFAULT_FORMAT: Format = 'apkg';

function csvEscape(value: string): string {
  if (value.includes('"') || value.includes(',') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function notesToCsv(notes: NoteInfo[]): string {
  if (notes.length === 0) {
    return '';
  }

  // Collect all unique field names (sorted by order from first note)
  const firstNote = notes[0];
  const fieldNames = Object.entries(firstNote.fields)
    .sort(([, a], [, b]) => a.order - b.order)
    .map(([name]) => name);

  const header = ['noteId', ...fieldNames, 'tags', 'modelName']
    .map(csvEscape)
    .join(',');

  const rows = notes.map(note => {
    const fieldValues = fieldNames.map(name =>
      csvEscape(note.fields[name]?.value ?? '')
    );
    return [
      String(note.noteId),
      ...fieldValues,
      csvEscape(note.tags.join(' ')),
      csvEscape(note.modelName),
    ].join(',');
  });

  return `${[header, ...rows].join('\n')}\n`;
}

export function createExportCommand(): Command {
  const command = new Command('export');

  command
    .description(
      'Export notes from Anki to .apkg, CSV, JSON, or an exchange archive (.zip)'
    )
    .argument('<deck>', 'Deck name to export')
    .argument('[output]', 'Output file path (default: <deck>.<format>)')
    .option(
      '-f, --format <fmt>',
      'Output format: apkg | csv | json | archive',
      DEFAULT_FORMAT
    )
    .option(
      '-q, --query <query>',
      'Extra query to filter notes (csv/json/archive, e.g. "tag:js")'
    )
    .option(
      '--include-sched',
      'Include scheduling/review history data (apkg only)'
    )
    .option(
      '--deck-name <name>',
      'Override the deckName written into JSON output (default: source deck name)'
    )
    .action(
      async (
        deck: string,
        output: string | undefined,
        options: {
          format: string;
          query?: string;
          includeSched?: boolean;
          deckName?: string;
        }
      ) => {
        const format = options.format as Format;
        if (!FORMATS.includes(format)) {
          console.error(
            chalk.red(
              `Unknown format "${format}". Use apkg, csv, json, or archive.`
            )
          );
          process.exit(1);
        }
        if (format === 'archive' && options.deckName) {
          console.error(
            chalk.red(
              '--deck-name applies to JSON only; an archive keeps each card in its own deck.'
            )
          );
          process.exit(1);
        }

        const client = new AnkiClient();

        const connSpinner = ora(ANKI_MESSAGES.CONNECTING).start();
        if (!(await client.ping())) {
          connSpinner.fail(ANKI_MESSAGES.CANNOT_CONNECT);
          process.exit(1);
        }
        connSpinner.succeed(ANKI_MESSAGES.CONNECTED);

        // Verify deck exists
        const decks = await client.getDeckNames();
        if (!decks.includes(deck)) {
          console.error(chalk.red(`Deck "${deck}" not found`));
          console.log(chalk.gray('Available decks:'));
          decks.forEach(d => console.log(chalk.gray(`  - ${d}`)));
          process.exit(1);
        }

        // Resolve output path
        const safeName = deckFileName(deck);
        const outputPath = output
          ? path.resolve(output)
          : path.resolve(process.cwd(), `${safeName}.${EXTENSIONS[format]}`);

        const outputDir = path.dirname(outputPath);
        if (!fs.existsSync(outputDir)) {
          console.error(
            chalk.red(`Output directory does not exist: ${outputDir}`)
          );
          process.exit(1);
        }

        // ── .apkg export (via AnkiConnect) ─────────────────────────────────
        if (format === 'apkg') {
          const exportSpinner = ora(`Exporting "${deck}"…`).start();
          try {
            const missingCards = options.includeSched
              ? await cardsMissingFromPackage(deck, client)
              : 0;
            const ok = await client.exportPackage(
              deck,
              outputPath,
              options.includeSched ?? false
            );

            if (!ok) {
              exportSpinner.fail('AnkiConnect failed to export the deck');
              process.exit(1);
            }

            if (!fs.existsSync(outputPath)) {
              exportSpinner.fail('Export file was not created');
              process.exit(1);
            }

            const size = fs.statSync(outputPath).size;
            const sizeStr =
              size >= 1024 * 1024
                ? `${(size / (1024 * 1024)).toFixed(1)} MB`
                : `${Math.round(size / 1024)} KB`;

            exportSpinner.succeed(
              `Exported "${deck}" → ${chalk.cyan(outputPath)} ${chalk.gray(`(${sizeStr})`)}`
            );
            if (options.includeSched) {
              console.log(chalk.gray('  Scheduling data included'));
              if (missingCards > 0) {
                console.log(
                  chalk.yellow(
                    `  ⚠️  ${missingCardsWarning({ deck, path: outputPath, missingCards })}`
                  )
                );
              }
            }
          } catch (error) {
            exportSpinner.fail(
              chalk.red(
                `Export failed: ${error instanceof Error ? error.message : String(error)}`
              )
            );
            process.exit(1);
          }
          return;
        }

        // ── Exchange archive (models, card decks, media) ──────────────────
        if (format === 'archive') {
          const spinner = ora('Reading notes, models and media…').start();
          try {
            const createdAt = new Date().toISOString();
            const input = await collectExchangeArchiveInput(client, {
              deck,
              query: options.query,
              createdAt,
              generator: { name: 'ankiniki-cli', version: APP_CONFIG.VERSION },
            });
            const files = buildExchangeArchiveFiles(input, sha256Hex);
            fs.writeFileSync(
              outputPath,
              await zipArchiveFiles(files, createdAt)
            );
            spinner.succeed(
              `Exported ${input.notes.length} note${input.notes.length !== 1 ? 's' : ''}, ${input.cards.length} card${input.cards.length !== 1 ? 's' : ''}, ${input.models.length} model${input.models.length !== 1 ? 's' : ''} and ${input.media.length} media file${input.media.length !== 1 ? 's' : ''} → ${chalk.cyan(outputPath)}`
            );
            console.log(
              chalk.gray(
                '  Not included: scheduling, review history, note GUIDs, deck options'
              )
            );
          } catch (error) {
            spinner.fail(
              chalk.red(
                error instanceof ExchangeArchiveError
                  ? error.message
                  : `Export failed: ${error instanceof Error ? error.message : String(error)}`
              )
            );
            process.exit(1);
          }
          return;
        }

        // ── CSV / JSON export (via findNotes + notesInfo) ──────────────────
        const fullQuery = deckSearch(deck, options.query);

        const searchSpinner = ora('Fetching notes…').start();
        let noteIds: number[];
        try {
          noteIds = await client.findNotes(fullQuery);
        } catch (error) {
          searchSpinner.fail(
            chalk.red(
              `Search failed: ${error instanceof Error ? error.message : String(error)}`
            )
          );
          process.exit(1);
        }

        if (noteIds.length === 0) {
          searchSpinner.fail(chalk.yellow('No notes found in that deck.'));
          process.exit(1);
        }

        let notes: NoteInfo[];
        try {
          notes = await client.notesInfo(noteIds);
          searchSpinner.succeed(
            `Fetched ${chalk.white.bold(String(notes.length))} note${notes.length !== 1 ? 's' : ''}`
          );
        } catch (error) {
          searchSpinner.fail(
            chalk.red(
              `Failed to fetch note details: ${error instanceof Error ? error.message : String(error)}`
            )
          );
          process.exit(1);
        }

        const writeSpinner = ora(`Writing ${format.toUpperCase()}…`).start();
        try {
          const content =
            format === 'csv'
              ? notesToCsv(notes)
              : serializeAnkiNotes(notes, options.deckName ?? deck);
          fs.writeFileSync(outputPath, content, 'utf8');

          const size = fs.statSync(outputPath).size;
          const sizeStr =
            size >= 1024 ? `${Math.round(size / 1024)} KB` : `${size} B`;

          writeSpinner.succeed(
            `Exported ${notes.length} note${notes.length !== 1 ? 's' : ''} → ${chalk.cyan(outputPath)} ${chalk.gray(`(${sizeStr})`)}`
          );
        } catch (error) {
          writeSpinner.fail(
            chalk.red(
              `Failed to write file: ${error instanceof Error ? error.message : String(error)}`
            )
          );
          process.exit(1);
        }
      }
    );

  return command;
}
