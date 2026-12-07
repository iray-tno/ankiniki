import { useMemo, useState, type ReactNode } from 'react';
import { View } from '@hozo/core';
import type { AnyContentPackage, ContentActivity } from '@ankiniki/shared';
import {
  DEFAULT_LOCAL_PROFILE_ID,
  buildPracticeSessionRecord,
  createBrowserPracticeStorage,
  createPracticeSession,
  getCurrentPracticeStep,
  hidePracticeAnswer,
  recordPracticeRating,
  restartPracticeSession,
  retryNeedsReviewSteps,
  revealPracticeAnswer,
  summarizePracticeSession,
  withPracticePersistenceStatus,
  type PracticeSessionRecord,
  type PracticeSessionState,
  type PracticeStep,
  type PracticeStorageAdapter,
  type SelfRating,
} from '@ankiniki/learning';
import { PracticeCard } from './PracticeCard';
import { SessionControls } from './SessionControls';
import { SessionSummary } from './SessionSummary';

export interface PracticeSessionProps {
  content: AnyContentPackage;
  activityKinds?: ReadonlyArray<ContentActivity['kind']>;
  activityKeys?: ReadonlyArray<string>;
  appearance?: 'light' | 'dark';
  /** Host-provided persistence adapter; omit for default browser localStorage, or pass null to disable persistence. */
  storage?: PracticeStorageAdapter | null;
  profileId?: string;
  onOpenSource?: (url: string) => void;
  onComplete?: (record: PracticeSessionRecord) => void;
  renderAudio?: (step: PracticeStep) => ReactNode;
}

export function PracticeSession(props: PracticeSessionProps) {
  const sessionKey = JSON.stringify([
    props.content.packageId,
    props.content.revision,
    props.activityKinds ?? null,
    props.activityKeys ?? null,
    props.profileId ?? DEFAULT_LOCAL_PROFILE_ID,
  ]);
  return <PracticeSessionContent key={sessionKey} {...props} />;
}

function PracticeSessionContent({
  content,
  activityKinds,
  activityKeys,
  appearance = 'light',
  storage,
  profileId = DEFAULT_LOCAL_PROFILE_ID,
  onOpenSource,
  onComplete,
  renderAudio,
}: PracticeSessionProps) {
  const [state, setState] = useState<PracticeSessionState>(() =>
    createPracticeSession(content, { activityKinds, activityKeys })
  );

  const resolvedStorage = useMemo<PracticeStorageAdapter | null>(() => {
    if (storage === null) {
      return null;
    }
    if (storage !== undefined) {
      return storage;
    }
    return createBrowserPracticeStorage({ profileId });
  }, [storage, profileId]);

  const handleRevealedChange = (nextRevealed: boolean) => {
    setState(current =>
      nextRevealed ? revealPracticeAnswer(current) : hidePracticeAnswer(current)
    );
  };

  const handleRate = (rating: SelfRating) => {
    const next = recordPracticeRating(state, rating);
    if (next.phase !== 'completed') {
      setState(next);
      return;
    }
    const record = buildPracticeSessionRecord(
      next,
      resolvedStorage?.profileId ?? profileId
    );
    if (!resolvedStorage) {
      setState(next);
      onComplete?.(record);
      return;
    }
    const saved = resolvedStorage.saveSession(record);
    const updated = saved.ok
      ? withPracticePersistenceStatus(next, 'saved')
      : withPracticePersistenceStatus(next, saved.status, saved.message);
    setState(updated);
    onComplete?.(record);
  };

  if (state.phase === 'completed') {
    const summary = summarizePracticeSession(state);
    return (
      <SessionSummary
        title={state.title}
        packageId={state.packageId}
        revision={state.revision}
        license={state.license}
        summary={summary}
        persistenceStatus={state.persistenceStatus}
        persistenceMessage={state.persistenceMessage}
        appearance={appearance}
        onRestart={() => setState(current => restartPracticeSession(current))}
        onRetryNeedsReview={
          summary.needsReviewCount > 0
            ? () => setState(current => retryNeedsReviewSteps(current))
            : undefined
        }
      />
    );
  }

  const currentStep = getCurrentPracticeStep(state);
  if (!currentStep) {
    return null;
  }

  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-4'>
      <SessionControls
        currentIndex={state.currentIndex}
        totalSteps={state.steps.length}
        revealed={state.phase === 'revealed'}
        appearance={appearance}
        onRate={handleRate}
      />
      <PracticeCard
        appearance={appearance}
        content={content}
        item={currentStep.item}
        activityId={currentStep.activityId}
        revealed={state.phase === 'revealed'}
        onRevealedChange={handleRevealedChange}
        audio={renderAudio?.(currentStep)}
        onOpenSource={onOpenSource}
      />
    </View>
  );
}
