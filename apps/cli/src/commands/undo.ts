/**
 * Undo command - Put back the text an update of existing notes replaced
 */

import { Command } from 'commander';
import {
  applyUpdateUndo,
  nothingToUndo,
  planUpdateUndo,
  type UndoPlan,
  type UndoTarget,
} from '@ankiniki/shared';
import { AnkiClient } from '../anki-client';
import { askInTerminal, describeError, excerpts } from '../terminal';
import {
  listUpdateRecords,
  markUndone,
  type SavedRecord,
} from '../update-records';

interface UndoOptions {
  list?: boolean;
  preview?: boolean;
  yes?: boolean;
}

export function createUndoCommand(): Command {
  return new Command('undo')
    .description('Undo an update of existing notes (note import --update)')
    .argument('[id]', 'update to undo, from --list (default: the latest)')
    .option('--list', 'list the recorded updates')
    .option('--preview', 'show what would change without writing')
    .option('--yes', 'do not ask before changing notes')
    .action(async (id: string | undefined, options: UndoOptions) => {
      try {
        await runUndo(id, options, new AnkiClient());
      } catch (error) {
        console.error(`❌ Undo failed: ${describeError(error)}`);
        process.exitCode = 1;
      }
    });
}

function describeRecord({ id, record }: SavedRecord): string {
  const count = record.notes.length;
  const undone = record.undoneAt ? ', undone' : '';
  return `${id}  ${count} note${count === 1 ? '' : 's'} from ${record.source}${undone}`;
}

export async function runUndo(
  id: string | undefined,
  options: UndoOptions,
  target: UndoTarget,
  confirm: (message: string) => Promise<boolean> = askInTerminal
): Promise<void> {
  const { records, unreadable } = listUpdateRecords();
  unreadable.forEach(file => console.error(`⚠️  Cannot read ${file}`));
  if (options.list) {
    console.log(
      records.map(describeRecord).join('\n') || 'No updates are recorded.'
    );
    return;
  }
  const saved = id
    ? records.find(entry => entry.id === id)
    : records.find(entry => !entry.record.undoneAt);
  if (!saved) {
    throw new Error(
      id
        ? `there is no update "${id}". See note undo --list`
        : 'no update is left to undo'
    );
  }

  console.log(`\n↩️  ${describeRecord(saved)}`);
  const plan = await planUpdateUndo(saved.record, target);
  displayPlan(plan);
  if (plan.undos.length === 0) {
    console.log('\nNothing to change.');
    if (nothingToUndo(plan) && !options.preview && !saved.record.undoneAt) {
      markUndone(saved);
    }
    return;
  }
  if (options.preview) {
    console.log('\nRun without --preview to change these notes.');
    return;
  }
  const count = plan.undos.length;
  if (
    !options.yes &&
    !(await confirm(`Change ${count} note${count === 1 ? '' : 's'} back?`))
  ) {
    console.log('\nCancelled. Nothing was written.');
    return;
  }

  const result = await applyUpdateUndo(saved.record, plan, target);
  console.log(`\n  Changed ${result.undone.length} note(s) back`);
  if (result.failure) {
    const { noteId, message } = result.failure;
    console.error(`❌ Undo stopped at note ${noteId}: ${message}`);
    process.exitCode = 1;
    return;
  }
  if (plan.skipped.length === 0) {
    markUndone(saved);
  }
  console.log('✅ Undo complete.');
}

function displayPlan(plan: UndoPlan): void {
  console.log(
    `  ${plan.undos.length} to change back, ${plan.unchanged.length} already as before, ${plan.skipped.length} left alone`
  );
  for (const { noteId, fields, tagsToRemove, tagsToAdd } of plan.undos) {
    console.log(`    ✏️  note ${noteId}`);
    for (const { name, before, after } of fields) {
      const [now, restored] = excerpts(before, after);
      console.log(`       ${name}:\n         - ${now}\n         + ${restored}`);
    }
    if (tagsToRemove.length > 0) {
      console.log(`       tags: - ${tagsToRemove.join(', ')}`);
    }
    if (tagsToAdd.length > 0) {
      console.log(`       tags: + ${tagsToAdd.join(', ')}`);
    }
  }
  for (const note of plan.skipped) {
    console.log(
      `    ⚠️  note ${note.noteId}: ${
        note.reason === 'missing'
          ? 'no longer in Anki'
          : `edited in Anki after the update (${note.fields.join(', ')})`
      }`
    );
  }
}
