import {
  contentActivityKey,
  type AnyContentItem,
  type AnyContentPackage,
  type ContentActivity,
} from '@ankiniki/shared';

export type SelfRating = 'recalled' | 'unsure' | 'again';

export interface SelfRatingOption {
  rating: SelfRating;
  label: string;
  description: string;
}

/**
 * Self-assessment options for short practice sessions. These reflect the
 * learner's own recall judgment, not objective grading or SRS scheduling.
 */
export const SELF_RATING_OPTIONS: ReadonlyArray<SelfRatingOption> = [
  {
    rating: 'recalled',
    label: '思い出せた',
    description: '答えを自分で思い出せた',
  },
  {
    rating: 'unsure',
    label: 'あいまい',
    description: '一部だけ思い出せた・確認が必要',
  },
  {
    rating: 'again',
    label: 'もう一度',
    description: '答えを確認してやり直したい',
  },
];

export interface PracticeStep {
  key: string;
  itemId: string;
  activityId: string;
  item: AnyContentItem;
  activity: ContentActivity;
}

export interface PracticeAttempt {
  activityKey: string;
  itemId: string;
  activityId: string;
  rating: SelfRating;
  recordedAt: string;
}

export type PracticePersistenceStatus =
  | 'idle'
  | 'saved'
  | 'unavailable'
  | 'error';

export type PracticePhase = 'prompt' | 'revealed' | 'completed';

export interface PracticeSessionState {
  packageId: string;
  revision: number;
  title: string;
  license?: string;
  allSteps: PracticeStep[];
  steps: PracticeStep[];
  currentIndex: number;
  phase: PracticePhase;
  attempts: PracticeAttempt[];
  persistenceStatus: PracticePersistenceStatus;
  persistenceMessage?: string;
}

export interface CreatePracticeSessionOptions {
  activityKinds?: ReadonlyArray<ContentActivity['kind']>;
  activityKeys?: ReadonlyArray<string>;
  /** Previously rated prefix of this exact selection, in presentation order. */
  initialAttempts?: ReadonlyArray<PracticeAttempt>;
}

export interface PracticeSessionSummary {
  totalSteps: number;
  completedCount: number;
  counts: Record<SelfRating, number>;
  needsReviewCount: number;
}

export function buildPracticeSteps(
  content: AnyContentPackage,
  options: CreatePracticeSessionOptions = {}
): PracticeStep[] {
  const kindFilter = options.activityKinds
    ? new Set(options.activityKinds)
    : null;
  const allSteps: PracticeStep[] = [];
  for (const item of content.items) {
    for (const activity of item.activities) {
      if (kindFilter && !kindFilter.has(activity.kind)) {
        continue;
      }
      allSteps.push({
        key: contentActivityKey(
          content.packageId,
          item.itemId,
          activity.activityId
        ),
        itemId: item.itemId,
        activityId: activity.activityId,
        item,
        activity,
      });
    }
  }
  if (!options.activityKeys) {
    return allSteps;
  }
  const byKey = new Map(allSteps.map(step => [step.key, step]));
  const selected: PracticeStep[] = [];
  for (const key of options.activityKeys) {
    const match = byKey.get(key);
    if (!match) {
      throw new Error(`Unknown practice activity key: ${key}`);
    }
    selected.push(match);
  }
  return selected;
}

export function createPracticeSession(
  content: AnyContentPackage,
  options: CreatePracticeSessionOptions = {}
): PracticeSessionState {
  const steps = buildPracticeSteps(content, options);
  if (steps.length === 0) {
    throw new Error('Practice session requires at least one activity step');
  }
  const attempts = [...(options.initialAttempts ?? [])];
  if (
    attempts.length >= steps.length ||
    attempts.some(
      (attempt, i) =>
        attempt.activityKey !== steps[i].key ||
        attempt.itemId !== steps[i].itemId ||
        attempt.activityId !== steps[i].activityId
    )
  ) {
    throw new Error('Saved attempts do not match the unfinished session');
  }
  return {
    packageId: content.packageId,
    revision: content.revision,
    title: content.title,
    ...(content.license ? { license: content.license } : {}),
    allSteps: steps,
    steps,
    currentIndex: attempts.length,
    phase: 'prompt',
    attempts,
    persistenceStatus: 'idle',
  };
}

export function getCurrentPracticeStep(
  state: PracticeSessionState
): PracticeStep | null {
  if (state.phase === 'completed') {
    return null;
  }
  return state.steps[state.currentIndex] ?? null;
}

export function revealPracticeAnswer(
  state: PracticeSessionState
): PracticeSessionState {
  if (state.phase !== 'prompt') {
    return state;
  }
  return { ...state, phase: 'revealed' };
}

export function hidePracticeAnswer(
  state: PracticeSessionState
): PracticeSessionState {
  if (state.phase !== 'revealed') {
    return state;
  }
  return { ...state, phase: 'prompt' };
}

export function togglePracticeAnswer(
  state: PracticeSessionState
): PracticeSessionState {
  if (state.phase === 'prompt') {
    return { ...state, phase: 'revealed' };
  }
  if (state.phase === 'revealed') {
    return { ...state, phase: 'prompt' };
  }
  return state;
}

export function recordPracticeRating(
  state: PracticeSessionState,
  rating: SelfRating,
  recordedAt: string = new Date().toISOString()
): PracticeSessionState {
  if (state.phase !== 'revealed') {
    throw new Error('Reveal the answer before recording a self-rating');
  }
  const current = state.steps[state.currentIndex];
  if (!current) {
    throw new Error('Cannot record a rating without an active practice step');
  }
  const nextAttempts: PracticeAttempt[] = [
    ...state.attempts,
    {
      activityKey: current.key,
      itemId: current.itemId,
      activityId: current.activityId,
      rating,
      recordedAt,
    },
  ];
  const nextIndex = state.currentIndex + 1;
  if (nextIndex >= state.steps.length) {
    return {
      ...state,
      attempts: nextAttempts,
      currentIndex: state.steps.length,
      phase: 'completed',
    };
  }
  return {
    ...state,
    attempts: nextAttempts,
    currentIndex: nextIndex,
    phase: 'prompt',
  };
}

export function restartPracticeSession(
  state: PracticeSessionState
): PracticeSessionState {
  return {
    ...state,
    steps: state.allSteps,
    currentIndex: 0,
    phase: 'prompt',
    attempts: [],
    persistenceStatus: 'idle',
    persistenceMessage: undefined,
  };
}

export function retryNeedsReviewSteps(
  state: PracticeSessionState
): PracticeSessionState {
  const reviewKeys = new Set(
    state.attempts
      .filter(attempt => attempt.rating !== 'recalled')
      .map(attempt => attempt.activityKey)
  );
  const subset = state.steps.filter(step => reviewKeys.has(step.key));
  if (subset.length === 0) {
    return restartPracticeSession(state);
  }
  return {
    ...state,
    steps: subset,
    currentIndex: 0,
    phase: 'prompt',
    attempts: [],
    persistenceStatus: 'idle',
    persistenceMessage: undefined,
  };
}

export function withPracticePersistenceStatus(
  state: PracticeSessionState,
  status: PracticePersistenceStatus,
  message?: string
): PracticeSessionState {
  return {
    ...state,
    persistenceStatus: status,
    ...(message !== undefined ? { persistenceMessage: message } : {}),
  };
}

export function summarizePracticeSession(
  state: PracticeSessionState
): PracticeSessionSummary {
  const counts: Record<SelfRating, number> = {
    recalled: 0,
    unsure: 0,
    again: 0,
  };
  for (const attempt of state.attempts) {
    counts[attempt.rating]++;
  }
  return {
    totalSteps: state.steps.length,
    completedCount: state.attempts.length,
    counts,
    needsReviewCount: counts.unsure + counts.again,
  };
}
