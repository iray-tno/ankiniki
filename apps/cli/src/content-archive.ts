import path from 'node:path';
import {
  APP_CONFIG,
  buildExchangeArchiveFiles,
  contentArchiveInput,
} from '@ankiniki/shared';
import { sha256Hex, zipArchiveFiles } from './commands/export';
import { parseReleaseTime } from './content-apkg';
import {
  readContentAsset,
  type ContentValidationOptions,
} from './content-files';
import { assertLessonOutput, writeLessonOutput } from './content-output';
import { lessonDeck, loadLesson } from './lesson';

export interface ContentArchiveExportOptions extends ContentValidationOptions {
  /** When the lesson was changed; now, unless given. */
  modifiedAt?: string;
  deck?: string;
  force?: boolean;
}

/** The verified files of a lesson's exchange archive, and where it came from. */
export function lessonArchiveFiles(
  filePath: string,
  options: Omit<ContentArchiveExportOptions, 'force'>
) {
  const lesson = loadLesson(filePath, options);
  const { content } = lesson;
  if (options.modifiedAt) {
    // A time in the future would make every later version look old.
    parseReleaseTime(options.modifiedAt);
  }
  const createdAt = options.modifiedAt ?? new Date().toISOString();
  const deck = lessonDeck(content, options.deck);
  const input = contentArchiveInput(content, {
    deck,
    createdAt,
    generator: { name: 'ankiniki-cli', version: APP_CONFIG.VERSION },
    readAsset: asset => readContentAsset(lesson.root, asset),
    sha256: sha256Hex,
  });
  const files = buildExchangeArchiveFiles(input, sha256Hex);
  return { lesson, input, files, deck, createdAt };
}

/** Writes a lesson as an exchange archive, to be studied with or without Anki. */
export async function exportContentArchive(
  filePath: string,
  output: string,
  options: ContentArchiveExportOptions = {}
) {
  const outputPath = path.resolve(output);
  if (path.extname(outputPath).toLowerCase() !== '.zip') {
    throw new Error('Choose an archive filename ending in .zip');
  }
  const { lesson, input, files, deck, createdAt } = lessonArchiveFiles(
    filePath,
    options
  );
  const inputs = [lesson.sourcePath, ...lesson.assetPaths.values()];
  const force = options.force === true;
  assertLessonOutput(outputPath, inputs, force);
  const bytes = await zipArchiveFiles(files, createdAt);
  assertLessonOutput(outputPath, inputs, force);
  writeLessonOutput(outputPath, bytes, force);
  return {
    packageId: lesson.content.packageId,
    revision: lesson.content.revision,
    noteCount: input.notes.length,
    mediaCount: input.media.length,
    deck,
    modifiedAt: createdAt,
    outputPath,
    checkedForPublication: options.public === true,
  };
}
