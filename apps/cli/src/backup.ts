import fs from 'node:fs';
import path from 'node:path';
import {
  cardsMissingFromPackage,
  deckFileName,
  type BackupTarget,
} from '@ankiniki/shared';

export interface DeckBackup {
  deck: string;
  path: string;
  /** Cards of the deck that a filtered deck had borrowed. */
  missingCards: number;
}

/** Local time, as in `2026-12-24_130509`. */
function stamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()];
  return `${day.map(two).join('-')}_${time.map(two).join('')}`;
}

/**
 * Writes a package of each deck, with scheduling, to a new file in the folder.
 * Throws at the first one that fails, so nothing is changed without a backup.
 */
export async function backUpDecks(
  decks: string[],
  folder: string,
  anki: BackupTarget,
  now = new Date()
): Promise<DeckBackup[]> {
  // Anki writes the files, and may have another working directory.
  const directory = path.resolve(folder);
  fs.mkdirSync(directory, { recursive: true });
  const backups: DeckBackup[] = [];
  for (const deck of decks) {
    const name = `${deckFileName(deck)}-${stamp(now)}`;
    let file = path.join(directory, `${name}.apkg`);
    for (let n = 2; fs.existsSync(file); n++) {
      file = path.join(directory, `${name}-${n}.apkg`);
    }
    const missingCards = await cardsMissingFromPackage(deck, anki);
    if (!(await anki.exportPackage(deck, file, true))) {
      throw new Error(`Anki could not export the deck "${deck}"`);
    }
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      throw new Error(
        `Anki reported a backup, but ${file} is not there. Is Anki running on another computer or outside WSL?`
      );
    }
    backups.push({ deck, path: file, missingCards });
  }
  return backups;
}

export function missingCardsWarning({ deck, missingCards }: DeckBackup) {
  return `${missingCards} card(s) of "${deck}" are in a filtered deck and not in this file. Empty the filtered deck in Anki to include them.`;
}
