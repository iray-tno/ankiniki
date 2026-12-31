import path from 'node:path';
import {
  inLessonOrder,
  keepNoteTypeLooks,
  practicesOnlyInAnki,
  readExchangeArchiveFiles,
  type BackupTarget,
  type ExchangeUpdatePlanTarget,
  type ExchangeUpdateTarget,
} from '@ankiniki/shared';
import { sha256Hex } from './commands/export';
import { runArchiveUpdate } from './commands/import';
import { lessonArchiveFiles } from './content-archive';
import { askInTerminal } from './terminal';

export interface ContentPushOptions {
  deck?: string;
  preview?: boolean;
  yes?: boolean;
  backup?: string;
}

/**
 * Brings a running Anki up to date with a lesson: adds its new practices, and
 * changes those whose text changed. Scheduling stays, and nothing is deleted.
 */
export async function pushLesson(
  filePath: string,
  options: ContentPushOptions,
  target: ExchangeUpdatePlanTarget & ExchangeUpdateTarget & BackupTarget,
  confirm: (message: string) => Promise<boolean> = askInTerminal
): Promise<void> {
  const { lesson, files, deck } = lessonArchiveFiles(filePath, {
    deck: options.deck,
  });
  const { content } = lesson;
  console.log(`📘 ${content.title} → ${deck}`);
  const archive = await keepNoteTypeLooks(
    inLessonOrder(readExchangeArchiveFiles(files, sha256Hex), content),
    target
  );
  await runArchiveUpdate(
    archive,
    path.basename(filePath),
    { yes: options.yes, backup: options.backup },
    options.preview === true,
    target,
    confirm
  );
  const left = await practicesOnlyInAnki(content, target);
  if (left.length > 0) {
    console.log(
      `\n⚠️  No longer in the lesson, but still in Anki. Delete them there if you do not need them:`
    );
    left.forEach(key => console.log(`    ${key}`));
  }
}
