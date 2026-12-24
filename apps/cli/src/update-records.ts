import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UpdateRecordSchema, type UpdateRecord } from '@ankiniki/shared';

export interface SavedRecord {
  /** File name without its extension; sorts by time. */
  id: string;
  record: UpdateRecord;
}

/** The desktop reads and writes the same folder. */
export const updateRecordsFolder = () =>
  process.env.ANKINIKI_UPDATES_PATH ||
  path.join(os.homedir(), '.ankiniki', 'updates');

const fileOf = (id: string) => path.join(updateRecordsFolder(), `${id}.json`);

export function saveUpdateRecord(record: UpdateRecord): string {
  const id = record.createdAt.replace(/:/g, '-');
  fs.mkdirSync(updateRecordsFolder(), { recursive: true });
  // Never replaces a record: it may be the only copy of the old text.
  fs.writeFileSync(fileOf(id), JSON.stringify(record, null, 2), {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  });
  return id;
}

export function markUndone({ id, record }: SavedRecord, now = new Date()) {
  const file = fileOf(id);
  const undone = { ...record, undoneAt: now.toISOString() };
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(undone, null, 2), {
    mode: 0o600,
    flush: true,
  });
  fs.renameSync(`${file}.tmp`, file);
}

/** Newest first. */
export function listUpdateRecords(): {
  records: SavedRecord[];
  unreadable: string[];
} {
  const folder = updateRecordsFolder();
  const records: SavedRecord[] = [];
  const unreadable: string[] = [];
  const names = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  for (const name of names.filter(n => n.endsWith('.json')).sort()) {
    try {
      const text = fs.readFileSync(path.join(folder, name), 'utf8');
      const record = UpdateRecordSchema.parse(JSON.parse(text));
      records.unshift({ id: name.slice(0, -'.json'.length), record });
    } catch {
      unreadable.push(path.join(folder, name));
    }
  }
  return { records, unreadable };
}
