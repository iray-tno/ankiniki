import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Refuses to replace anything but a regular file the user agreed to replace,
 * and never a file the lesson is made of.
 */
export function assertLessonOutput(
  outputPath: string,
  inputs: string[],
  force: boolean
) {
  const stat = fs.lstatSync(outputPath, { throwIfNoEntry: false });
  if (!stat) {
    return;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('Output must be a regular file, not a link or directory');
  }
  const realOutput = fs.realpathSync(outputPath);
  if (
    inputs.some(input =>
      process.platform === 'win32'
        ? input.toLowerCase() === realOutput.toLowerCase()
        : input === realOutput
    )
  ) {
    throw new Error('Output cannot replace a lesson input');
  }
  if (!force) {
    throw new Error(
      'Output already exists; choose another path or use --force'
    );
  }
}

/** Writes the whole file or nothing. Without `force` it must be a new file. */
export function writeLessonOutput(
  outputPath: string,
  data: string | Uint8Array,
  force: boolean
) {
  if (force) {
    const staged = path.join(
      path.dirname(outputPath),
      `.ankiniki-${randomUUID()}.tmp`
    );
    try {
      fs.writeFileSync(staged, data, { flag: 'wx' });
      fs.renameSync(staged, outputPath);
    } finally {
      fs.rmSync(staged, { force: true });
    }
    return;
  }
  // Not a hard link to a temporary file: for seconds afterwards, Windows then
  // sometimes refuses to replace the file with --force.
  const file = fs.openSync(outputPath, 'wx');
  let written = false;
  try {
    fs.writeFileSync(file, data);
    written = true;
  } finally {
    fs.closeSync(file);
    if (!written) {
      fs.rmSync(outputPath, { force: true });
    }
  }
}
