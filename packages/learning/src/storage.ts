import { z } from 'zod';
import type { PracticeAttempt, PracticeSessionState } from './session';

export const PRACTICE_HISTORY_FORMAT = 'ankiniki-practice-history';
export const PRACTICE_HISTORY_VERSION = 1;
export const DEFAULT_LOCAL_PROFILE_ID = 'local';

const identity = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const selfRating = z.enum(['recalled', 'unsure', 'again']);

export const PracticeAttemptSchema = z
  .object({
    activityKey: z.string().min(1),
    itemId: identity,
    activityId: identity,
    rating: selfRating,
    recordedAt: z.string().min(1),
  })
  .strict();

export const PracticeSessionRecordSchema = z
  .object({
    format: z.literal(PRACTICE_HISTORY_FORMAT),
    formatVersion: z.literal(PRACTICE_HISTORY_VERSION),
    profileId: identity,
    packageId: identity,
    revision: z.number().int().safe().positive(),
    completedAt: z.string().min(1),
    attempts: z.array(PracticeAttemptSchema).min(1),
  })
  .strict();

export type PracticeSessionRecord = z.infer<typeof PracticeSessionRecordSchema>;

export type PracticeStorageSaveResult =
  | { ok: true; status: 'saved' }
  | { ok: false; status: 'unavailable' | 'error'; message: string };

export type PracticeStorageLoadResult =
  | { ok: true; records: PracticeSessionRecord[] }
  | {
      ok: false;
      status: 'unavailable' | 'error';
      message: string;
      records: [];
    };

export interface PracticeStorageAdapter {
  readonly profileId: string;
  saveSession(record: PracticeSessionRecord): PracticeStorageSaveResult;
  loadSessions(packageId: string): PracticeStorageLoadResult;
}

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function practiceStorageKey(
  profileId: string,
  packageId: string
): string {
  return `ankiniki:practice:v1:${identity.parse(profileId)}:${identity.parse(packageId)}`;
}

export function buildPracticeSessionRecord(
  state: PracticeSessionState,
  profileId: string = DEFAULT_LOCAL_PROFILE_ID,
  completedAt: string = new Date().toISOString()
): PracticeSessionRecord {
  const attempts: PracticeAttempt[] = state.attempts.map(attempt => ({
    ...attempt,
  }));
  return PracticeSessionRecordSchema.parse({
    format: PRACTICE_HISTORY_FORMAT,
    formatVersion: PRACTICE_HISTORY_VERSION,
    profileId,
    packageId: state.packageId,
    revision: state.revision,
    completedAt,
    attempts,
  });
}

function resolveDefaultBrowserStorage(): KeyValueStorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: KeyValueStorageLike })
      .localStorage;
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function'
    ) {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

export interface BrowserPracticeStorageOptions {
  storage?: KeyValueStorageLike | null;
  profileId?: string;
  maxRecords?: number;
}

/**
 * Stores personal practice records separately from lesson sources, scoped by
 * local profileId and packageId. Failures never throw so sessions keep running.
 */
export function createBrowserPracticeStorage(
  options: BrowserPracticeStorageOptions = {}
): PracticeStorageAdapter {
  const profileId = identity.parse(
    options.profileId ?? DEFAULT_LOCAL_PROFILE_ID
  );
  const maxRecords = options.maxRecords ?? 50;
  const getStorage = () =>
    options.storage !== undefined
      ? options.storage
      : resolveDefaultBrowserStorage();

  function loadSessions(packageId: string): PracticeStorageLoadResult {
    const store = getStorage();
    if (!store) {
      return {
        ok: false,
        status: 'unavailable',
        message: 'Browser storage is unavailable in this environment',
        records: [],
      };
    }
    try {
      const raw = store.getItem(practiceStorageKey(profileId, packageId));
      if (!raw) {
        return { ok: true, records: [] };
      }
      const parsed: unknown = JSON.parse(raw);
      const checked = z.array(PracticeSessionRecordSchema).safeParse(parsed);
      if (!checked.success) {
        return {
          ok: false,
          status: 'error',
          message: 'Saved practice history has an unexpected format',
          records: [],
        };
      }
      return { ok: true, records: checked.data };
    } catch (error) {
      return {
        ok: false,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
        records: [],
      };
    }
  }

  function saveSession(
    record: PracticeSessionRecord
  ): PracticeStorageSaveResult {
    const store = getStorage();
    if (!store) {
      return {
        ok: false,
        status: 'unavailable',
        message: 'Browser storage is unavailable in this environment',
      };
    }
    try {
      const validated = PracticeSessionRecordSchema.parse({
        ...record,
        profileId,
      });
      const existing = loadSessions(validated.packageId);
      const previous = existing.ok ? existing.records : [];
      const next = [...previous, validated].slice(-maxRecords);
      store.setItem(
        practiceStorageKey(profileId, validated.packageId),
        JSON.stringify(next)
      );
      return { ok: true, status: 'saved' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isDenied =
        error instanceof Error &&
        (error.name === 'SecurityError' ||
          /denied|blocked|disabled/i.test(message));
      return {
        ok: false,
        status: isDenied ? 'unavailable' : 'error',
        message,
      };
    }
  }

  return { profileId, saveSession, loadSessions };
}

export function createMemoryPracticeStorage(
  options: { profileId?: string; maxRecords?: number } = {}
): PracticeStorageAdapter {
  const data = new Map<string, string>();
  return createBrowserPracticeStorage({
    profileId: options.profileId,
    maxRecords: options.maxRecords,
    storage: {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value);
      },
    },
  });
}

export function createUnavailablePracticeStorage(
  reason: string = 'Storage is disabled by the host',
  profileId: string = DEFAULT_LOCAL_PROFILE_ID
): PracticeStorageAdapter {
  const resolvedProfile = identity.parse(profileId);
  return {
    profileId: resolvedProfile,
    saveSession: () => ({ ok: false, status: 'unavailable', message: reason }),
    loadSessions: () => ({
      ok: false,
      status: 'unavailable',
      message: reason,
      records: [],
    }),
  };
}
