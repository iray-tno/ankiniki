/**
 * Media command - Find and remove media files that no note uses
 */

import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import {
  checkMedia,
  deleteUnusedMedia,
  type AnkiConnectClient,
  type MediaCheck,
  type MediaCheckTarget,
} from '@ankiniki/shared';
import { AnkiClient } from '../anki-client';
import { askInTerminal, describeError } from '../terminal';

interface MediaOptions {
  all?: boolean;
  json?: boolean;
  yes?: boolean;
}

export type MediaTarget = MediaCheckTarget &
  Pick<AnkiConnectClient, 'mediaFolder' | 'deleteMediaFile'>;

export function createMediaCommand(): Command {
  const command = new Command('media').description(
    'Find and remove media files that no note uses'
  );
  const all = [
    '--all',
    'look at every file, not only the audio of lessons (ankiniki-*)',
  ] as const;
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      console.error(`❌ Media check failed: ${describeError(error)}`);
      process.exitCode = 1;
    }
  };
  command
    .command('check')
    .description('List unused and missing files without changing anything')
    .option(...all)
    .option('--json', 'write the result as JSON')
    .action((options: MediaOptions) =>
      run(() => runMediaCheck(options, new AnkiClient()))
    );
  command
    .command('clean')
    .description("Move unused files to Anki's media trash, after asking")
    .option(...all)
    .option('--yes', 'do not ask before removing')
    .action((options: MediaOptions) =>
      run(() => runMediaClean(options, new AnkiClient()))
    );
  return command;
}

/** Total size, or nothing when Anki's folder is not on this computer. */
async function sizeOf(
  files: string[],
  target: MediaTarget
): Promise<number | undefined> {
  if (files.length === 0) {
    return 0;
  }
  try {
    const folder = await target.mediaFolder();
    return files.reduce(
      (sum, file) => sum + fs.statSync(path.join(folder, file)).size,
      0
    );
  } catch {
    return undefined;
  }
}

function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) {
    return 'size unknown';
  }
  return bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function printCheck(
  { total, unused, missing, composing }: MediaCheck,
  bytes: number | undefined,
  all: boolean
) {
  const kind = all ? '' : ' from lessons';
  if (unused.length === 0) {
    console.log(`✅ No unused files${kind} (${total} files in all)`);
  } else {
    console.log(
      `🗑️  Unused files${kind}: ${unused.length} of ${total} files, ${formatSize(bytes)}`
    );
    unused.forEach(file => console.log(`    ${file}`));
  }
  if (missing.length > 0) {
    console.log(`\n⚠️  Used but missing: ${missing.length}`);
    missing.forEach(file => console.log(`    ${file}`));
  }
  if (all && composing.length > 0) {
    console.log(
      `\n⚠️  These note types put file names together from fields. Their files may be listed as unused although they are used:`
    );
    composing.forEach(name => console.log(`    ${name}`));
  }
}

export async function runMediaCheck(
  options: MediaOptions,
  target: MediaTarget
): Promise<void> {
  const check = await checkMedia(target, options);
  const bytes = await sizeOf(check.unused, target);
  if (options.json) {
    console.log(
      JSON.stringify({ ...check, unusedBytes: bytes ?? null }, null, 2)
    );
    return;
  }
  printCheck(check, bytes, options.all === true);
}

export async function runMediaClean(
  options: MediaOptions,
  target: MediaTarget,
  confirm: (message: string) => Promise<boolean> = askInTerminal
): Promise<void> {
  const check = await checkMedia(target, options);
  const bytes = await sizeOf(check.unused, target);
  printCheck(check, bytes, options.all === true);
  const count = check.unused.length;
  if (count === 0) {
    return;
  }
  console.log(
    "\nThey go to Anki's media trash. Until you empty it, Tools > Check Media > Restore Deleted brings them back. The next sync removes them from AnkiWeb and your other devices."
  );
  if (
    !options.yes &&
    !(await confirm(`Move ${count} unused files to Anki's media trash?`))
  ) {
    console.log('Nothing was removed.');
    return;
  }
  const { deleted, kept } = await deleteUnusedMedia(
    check.unused,
    target,
    options
  );
  console.log(`✅ Moved ${deleted.length} files to Anki's media trash`);
  if (kept.length > 0) {
    console.log(
      `⚠️  Still there, because a note uses them by now or Anki kept them:`
    );
    kept.forEach(file => console.log(`    ${file}`));
  }
}
