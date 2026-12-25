import { useMemo, useState, type ReactNode } from 'react';
import { Text, View } from '@hozo/core';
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
  type AudioAssetResolver,
  type AudioPlaybackAdapter,
  type AudioTimerScheduler,
  type PracticeAttempt,
  type PracticeSessionRecord,
  type PracticeSessionState,
  type PracticeStep,
  type PracticeStorageAdapter,
  type SelfRating,
} from '@ankiniki/learning';
import { AudioPractice } from './AudioPractice';
import { PracticeCard } from './PracticeCard';
import { SessionControls } from './SessionControls';
import { SessionSummary } from './SessionSummary';

export interface PracticeSessionProps {
  content: AnyContentPackage;
  activityKinds?: ReadonlyArray<ContentActivity['kind']>;
  activityKeys?: ReadonlyArray<string>;
  initialAttempts?: ReadonlyArray<PracticeAttempt>;
  /** Host checkpoint after an explicit rating, including the last one. */
  onRated?: (session: PracticeSessionState) => void;
  appearance?: 'light' | 'dark';
  /** Host-provided persistence adapter; omit for default browser localStorage, or pass null to disable persistence. */
  storage?: PracticeStorageAdapter | null;
  profileId?: string;
  onOpenSource?: (url: string) => void;
  onComplete?: (record: PracticeSessionRecord) => void;
  renderAudio?: (step: PracticeStep) => ReactNode;
  /** Host resolver for `audio-response` assets; enables interactive `AudioPractice`. */
  resolveAudioAsset?: AudioAssetResolver;
  /** Optional custom audio playback adapter (defaults to `@hozo/media/audio`). */
  audioAdapter?: AudioPlaybackAdapter;
  /** Optional custom timer scheduler for audio response waits. */
  audioTimer?: AudioTimerScheduler;
  /** Initial audio-first preference for `audio-response` steps. */
  defaultAudioFirst?: boolean;
  /** Interrupt active audio drills if the document moves to background. */
  interruptOnBackground?: boolean;
}

/** Asks for the answer aloud: this practice is not a card to read. */
function SpeakCue({ seconds, dark }: { seconds: number; dark: boolean }) {
  return (
    <Text
      className={
        dark
          ? 'rounded-xl bg-inset-night p-4 text-sm text-muted-night'
          : 'rounded-xl bg-inset p-4 text-sm text-muted'
      }
    >
      声に出して答えてから、答えを見てください
      {seconds > 0 ? `（目安：${seconds}秒）` : ''}。
    </Text>
  );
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
  initialAttempts,
  onRated,
  appearance = 'light',
  storage,
  profileId = DEFAULT_LOCAL_PROFILE_ID,
  onOpenSource,
  onComplete,
  renderAudio,
  resolveAudioAsset,
  audioAdapter,
  audioTimer,
  defaultAudioFirst = false,
  interruptOnBackground = true,
}: PracticeSessionProps) {
  const [state, setState] = useState<PracticeSessionState>(() =>
    createPracticeSession(content, {
      activityKinds,
      activityKeys,
      initialAttempts,
    })
  );
  const [audioFirst, setAudioFirst] = useState(defaultAudioFirst);
  const [revealedPromptKey, setRevealedPromptKey] = useState<string | null>(
    null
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
    onRated?.(next);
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

  const promptTextVisible = revealedPromptKey === currentStep.key;
  const usesBuiltInAudioPractice =
    !renderAudio &&
    currentStep.activity.kind === 'audio-response' &&
    (resolveAudioAsset !== undefined || audioAdapter !== undefined);

  const audioNode = renderAudio ? (
    renderAudio(currentStep)
  ) : usesBuiltInAudioPractice &&
    currentStep.activity.kind === 'audio-response' ? (
    <AudioPractice
      content={content}
      item={currentStep.item}
      activity={currentStep.activity}
      resolveAssetSrc={resolveAudioAsset}
      audioAdapter={audioAdapter}
      timer={audioTimer}
      audioFirst={audioFirst}
      onAudioFirstChange={next => {
        setAudioFirst(next);
        if (next) {
          setRevealedPromptKey(null);
        }
      }}
      promptTextVisible={promptTextVisible}
      onPromptTextVisibleChange={visible =>
        setRevealedPromptKey(visible ? currentStep.key : null)
      }
      answerRevealed={state.phase === 'revealed'}
      onAnswerReady={() => setState(current => revealPracticeAnswer(current))}
      interruptOnBackground={interruptOnBackground}
      appearance={appearance}
    />
  ) : undefined;

  const cue =
    currentStep.activity.kind === 'speak' ? (
      <SpeakCue
        seconds={currentStep.activity.responseSeconds}
        dark={appearance === 'dark'}
      />
    ) : undefined;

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
        hidePrompt={
          usesBuiltInAudioPractice && audioFirst && !promptTextVisible
        }
        audio={audioNode ?? cue}
        onOpenSource={onOpenSource}
      />
    </View>
  );
}
