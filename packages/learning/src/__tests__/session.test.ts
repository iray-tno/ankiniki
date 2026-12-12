import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  AnyContentPackageSchema,
  type AnyContentPackage,
} from '@ankiniki/shared';
import {
  SELF_RATING_OPTIONS,
  createPracticeSession,
  getCurrentPracticeStep,
  hidePracticeAnswer,
  recordPracticeRating,
  restartPracticeSession,
  retryNeedsReviewSteps,
  revealPracticeAnswer,
  summarizePracticeSession,
  togglePracticeAnswer,
  withPracticePersistenceStatus,
} from '../session';

const v1Lesson: AnyContentPackage = AnyContentPackageSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        '../../../../docs/examples/content/basic-practice/content.json',
        import.meta.url
      ),
      'utf8'
    )
  )
);

const v2Lesson: AnyContentPackage = AnyContentPackageSchema.parse(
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

describe('practice session state machine', () => {
  it('runs a full session, tracks self-ratings without objective score claims, and supports retrying missed items', () => {
    expect(SELF_RATING_OPTIONS.map(option => option.rating)).toEqual([
      'recalled',
      'unsure',
      'again',
    ]);

    let state = createPracticeSession(v2Lesson);
    expect(state.steps).toHaveLength(3);
    expect(state.phase).toBe('prompt');
    expect(getCurrentPracticeStep(state)?.itemId).toBe(
      'binary-search-midpoint'
    );

    expect(() => recordPracticeRating(state, 'recalled')).toThrow(
      'Reveal the answer'
    );

    state = togglePracticeAnswer(state);
    expect(state.phase).toBe('revealed');
    state = hidePracticeAnswer(state);
    expect(state.phase).toBe('prompt');
    state = revealPracticeAnswer(state);
    state = recordPracticeRating(state, 'recalled', '2026-12-07T00:00:01Z');

    expect(state.currentIndex).toBe(1);
    expect(state.phase).toBe('prompt');
    expect(getCurrentPracticeStep(state)?.itemId).toBe('html-escaping-code');

    state = revealPracticeAnswer(state);
    state = recordPracticeRating(state, 'unsure', '2026-12-07T00:00:02Z');

    state = revealPracticeAnswer(state);
    state = recordPracticeRating(state, 'again', '2026-12-07T00:00:03Z');

    expect(state.phase).toBe('completed');
    expect(getCurrentPracticeStep(state)).toBeNull();
    expect(summarizePracticeSession(state)).toEqual({
      totalSteps: 3,
      completedCount: 3,
      counts: { recalled: 1, unsure: 1, again: 1 },
      needsReviewCount: 2,
    });

    const retry = retryNeedsReviewSteps(state);
    expect(retry.phase).toBe('prompt');
    expect(retry.steps.map(step => step.itemId)).toEqual([
      'html-escaping-code',
      'english-greeting',
    ]);
    expect(retry.attempts).toEqual([]);

    const fullRestart = restartPracticeSession(retry);
    expect(fullRestart.steps).toHaveLength(3);
  });

  it('supports filtering by activity kind or explicit activity keys and keeps sessions isolated', () => {
    const first = createPracticeSession(v1Lesson, {
      activityKinds: ['recall'],
    });
    const second = createPracticeSession(v1Lesson, {
      activityKinds: ['recall'],
    });
    expect(first.steps).toHaveLength(3);
    expect(first.steps.every(step => step.activity.kind === 'recall')).toBe(
      true
    );

    const advancedFirst = recordPracticeRating(
      revealPracticeAnswer(first),
      'recalled',
      '2026-12-07T00:00:01Z'
    );
    expect(advancedFirst.currentIndex).toBe(1);
    expect(second.currentIndex).toBe(0);
    expect(second.phase).toBe('prompt');

    const picked = createPracticeSession(v2Lesson, {
      activityKeys: [
        'ankiniki.example.markdown-practice/english-greeting/spoken-response',
      ],
    });
    expect(picked.steps).toHaveLength(1);
    expect(picked.steps[0].activity.kind).toBe('audio-response');

    expect(() =>
      createPracticeSession(v2Lesson, {
        activityKeys: ['ankiniki.example.markdown-practice/missing/recall'],
      })
    ).toThrow('Unknown practice activity key');
  });

  it('resumes the exact rated prefix and rejects mismatched or finished attempts', () => {
    const first = createPracticeSession(v2Lesson);
    const { attempts } = recordPracticeRating(
      revealPracticeAnswer(first),
      'unsure'
    );
    const resumed = createPracticeSession(v2Lesson, {
      initialAttempts: attempts,
    });
    expect(resumed.phase).toBe('prompt');
    expect(getCurrentPracticeStep(resumed)?.key).toBe(first.steps[1].key);
    expect(summarizePracticeSession(resumed).needsReviewCount).toBe(1);
    expect(restartPracticeSession(resumed).attempts).toEqual([]);
    expect(() =>
      createPracticeSession(v2Lesson, {
        activityKeys: [first.steps[0].key],
        initialAttempts: attempts,
      })
    ).toThrow('unfinished');
    expect(() =>
      createPracticeSession(v2Lesson, {
        initialAttempts: [{ ...attempts[0], activityId: 'wrong' }],
      })
    ).toThrow('unfinished');
  });

  it('tracks persistence status without blocking session progression', () => {
    const state = withPracticePersistenceStatus(
      createPracticeSession(v2Lesson),
      'unavailable',
      'Storage blocked'
    );
    expect(state.persistenceStatus).toBe('unavailable');
    expect(state.persistenceMessage).toBe('Storage blocked');
  });
});
