import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { AnyContentPackageSchema } from '@ankiniki/shared';
import {
  createPracticeSession,
  recordPracticeRating,
  revealPracticeAnswer,
} from '../session';
import {
  buildPracticeSessionRecord,
  createBrowserPracticeStorage,
  createMemoryPracticeStorage,
  createUnavailablePracticeStorage,
  practiceStorageKey,
} from '../storage';

const lesson = AnyContentPackageSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        '../../../../docs/examples/content/markdown-practice/content.json',
        import.meta.url
      ),
      'utf8'
    )
  )
);

function completedRecord(profileId = 'local') {
  let state = createPracticeSession(lesson, { activityKinds: ['recall'] });
  state = recordPracticeRating(
    revealPracticeAnswer(state),
    'recalled',
    '2026-12-07T00:00:01Z'
  );
  state = recordPracticeRating(
    revealPracticeAnswer(state),
    'again',
    '2026-12-07T00:00:02Z'
  );
  return buildPracticeSessionRecord(state, profileId, '2026-12-07T00:00:03Z');
}

describe('practice history storage adapters', () => {
  it('separates saved history by profileId and packageId and retains revision provenance', () => {
    const storageA = createMemoryPracticeStorage({ profileId: 'reader-a' });
    const storageB = createMemoryPracticeStorage({ profileId: 'reader-b' });

    const save = storageA.saveSession(completedRecord('reader-a'));
    expect(save).toEqual({ ok: true, status: 'saved' });

    const loadedA = storageA.loadSessions(lesson.packageId);
    expect(loadedA.ok).toBe(true);
    expect(loadedA.records).toHaveLength(1);
    expect(loadedA.records[0].revision).toBe(lesson.revision);
    expect(loadedA.records[0].profileId).toBe('reader-a');

    const loadedB = storageB.loadSessions(lesson.packageId);
    expect(loadedB.ok).toBe(true);
    expect(loadedB.records).toEqual([]);

    expect(practiceStorageKey('reader-a', lesson.packageId)).toBe(
      `ankiniki:practice:v1:reader-a:${lesson.packageId}`
    );
  });

  it('degrades gracefully when browser storage is unavailable, denied or throws quota errors', () => {
    const unavailable = createUnavailablePracticeStorage('Private mode');
    expect(unavailable.saveSession(completedRecord())).toEqual({
      ok: false,
      status: 'unavailable',
      message: 'Private mode',
    });

    const securityBlocked = createBrowserPracticeStorage({
      storage: {
        getItem: () => null,
        setItem: () => {
          const error = new Error('Storage access denied');
          error.name = 'SecurityError';
          throw error;
        },
      },
    });
    expect(securityBlocked.saveSession(completedRecord())).toEqual({
      ok: false,
      status: 'unavailable',
      message: 'Storage access denied',
    });

    const quotaFull = createBrowserPracticeStorage({
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new Error('Quota exceeded');
        },
      },
    });
    expect(quotaFull.saveSession(completedRecord())).toEqual({
      ok: false,
      status: 'error',
      message: 'Quota exceeded',
    });

    const corrupted = createBrowserPracticeStorage({
      storage: {
        getItem: () => '{bad json',
        setItem: () => {},
      },
    });
    const loaded = corrupted.loadSessions(lesson.packageId);
    expect(loaded.ok).toBe(false);
    expect(loaded.records).toEqual([]);
  });
});
