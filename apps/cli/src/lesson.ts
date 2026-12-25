import path from 'node:path';
import type { AnyContentPackage } from '@ankiniki/shared';
import { compileLesson } from './content-build';
import {
  loadContentFile,
  type ContentValidationOptions,
} from './content-files';

/** Loads a lesson from its Markdown source or its compiled manifest. */
export function loadLesson(
  filePath: string,
  options: ContentValidationOptions = {}
) {
  if (path.extname(filePath).toLowerCase() === '.md') {
    return compileLesson(filePath, options);
  }
  const { content, manifestPath, root, assetPaths } = loadContentFile(
    filePath,
    options
  );
  return { content, sourcePath: manifestPath, root, assetPaths };
}

/** The deck a lesson goes to, checked for what Anki would refuse. */
export function lessonDeck(content: AnyContentPackage, deck?: string): string {
  const name = deck ?? `Ankiniki::${content.packageId}`;
  if (
    name.split('::').some(part => !part.trim()) ||
    [...name].some(
      char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
    )
  ) {
    throw new Error(
      'Deck name must be non-empty and contain no control characters'
    );
  }
  return name;
}
