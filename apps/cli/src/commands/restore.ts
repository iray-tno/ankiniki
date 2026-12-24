/**
 * Restore command - Import a deck backup (.apkg) through Anki
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Command } from 'commander';
import JSZip from 'jszip';
import {
  applyRestore,
  planRestore,
  type PackageNote,
  type RestoreTarget,
} from '@ankiniki/shared';
import { AnkiClient } from '../anki-client';
import { askInTerminal, describeError } from '../terminal';

interface RestoreOptions {
  preview?: boolean;
  yes?: boolean;
  openInAnki?: boolean;
}

export function createRestoreCommand(): Command {
  return new Command('restore')
    .description('Restore a deck backup (.apkg) with its scheduling')
    .argument('<file>', 'Package from "note import --backup", "export" or Anki')
    .option('--preview', 'show what would come back without importing')
    .option('--yes', 'do not ask before importing')
    .option(
      '--open-in-anki',
      "open the file in Anki's import dialog and choose the options there"
    )
    .action(async (file: string, options: RestoreOptions) => {
      try {
        await runRestore(file, options, new AnkiClient());
      } catch (error) {
        console.error(`❌ Restore failed: ${describeError(error)}`);
        process.exitCode = 1;
      }
    });
}

/** The notes of a package in the format Ankiniki's backups use. */
export async function readPackageNotes(file: string): Promise<PackageNote[]> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(fs.readFileSync(file));
  } catch (error) {
    throw new Error(`not a readable package: ${describeError(error)}`);
  }
  // Newer packages carry a stand-in collection.anki2 for old Anki versions.
  const collection = zip.file('collection.anki21b')
    ? null
    : (zip.file('collection.anki21') ?? zip.file('collection.anki2'));
  if (!collection) {
    throw new Error(
      'the notes in this package cannot be listed. Use --open-in-anki, or export it with "Support older Anki versions"'
    );
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-restore-'));
  try {
    const copy = path.join(folder, 'collection');
    fs.writeFileSync(copy, await collection.async('nodebuffer'));
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      return db
        .prepare('select id, mod from notes')
        .all()
        .map(row => ({ id: Number(row.id), mod: Number(row.mod) }));
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

export async function runRestore(
  file: string,
  options: RestoreOptions,
  target: RestoreTarget,
  confirm: (message: string) => Promise<boolean> = askInTerminal
): Promise<void> {
  // Anki reads the file, and may have another working directory.
  const absolute = path.resolve(file);
  if (!fs.existsSync(absolute)) {
    throw new Error(`there is no file ${absolute}`);
  }
  if (options.openInAnki) {
    await target.importFileInAnki(absolute);
    console.log(
      "Continue in Anki's import dialog. To get changed text back, set it to always update notes."
    );
    return;
  }

  const plan = await planRestore(await readPackageNotes(absolute), target);
  const { missing, updated, kept } = plan;
  console.log(`\n💾 ${absolute}`);
  console.log(
    `  ${missing.length} note(s) are not in Anki and come back with scheduling and review history`
  );
  console.log(
    `  ${updated.length} note(s) are older in Anki and get the text of the file`
  );
  console.log(
    `  ${kept.length} note(s) stay as they are, with their current text and scheduling`
  );
  if (kept.length > 0) {
    console.log(
      '\n  To put back text an update replaced, use note undo; for other text, --open-in-anki.'
    );
  }
  if (missing.length + updated.length === 0) {
    console.log('\nNothing to restore.');
    return;
  }
  if (options.preview) {
    console.log('\nRun without --preview to restore.');
    return;
  }
  if (!options.yes && !(await confirm('Import this backup into Anki?'))) {
    console.log('\nCancelled. Nothing was imported.');
    return;
  }

  const { restored, stillMissing } = await applyRestore(absolute, plan, target);
  console.log(`\n✅ Imported. ${restored.length} note(s) came back.`);
  if (stillMissing.length > 0) {
    console.error(
      `⚠️  ${stillMissing.length} note(s) did not come back under their old ID: ${stillMissing.slice(0, 10).join(', ')}`
    );
    process.exitCode = 1;
  }
}
