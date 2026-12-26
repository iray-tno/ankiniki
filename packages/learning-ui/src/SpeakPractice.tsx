import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Heading, Text, View } from '@hozo/core';
import type { AnyContentItem, AnyContentPackage } from '@ankiniki/shared';
import {
  SPEAK_RATE_PRESETS,
  SPEAK_WAIT_SECONDS_MAX,
  SPEAK_WAIT_SECONDS_MIN,
  SpeakPracticeController,
  type AudioTimerScheduler,
  type SpeakActivity,
  type SpeakPracticeState,
  type SpeakPracticeStepInput,
  type SpeechSynthesisAdapter,
} from '@ankiniki/learning';
import { createBrowserSpeechAdapter } from './BrowserSpeechAdapter';

export interface SpeakPracticeProps {
  content: Pick<AnyContentPackage, 'packageId' | 'revision' | 'title'>;
  item: AnyContentItem;
  activity: SpeakActivity;
  /** Optional custom local TTS adapter. Defaults to local-only Web Speech API. */
  speechAdapter?: SpeechSynthesisAdapter | null;
  /** Optional custom timer scheduler for deterministic tests. */
  timer?: AudioTimerScheduler;
  /** Automatically start the countdown when entering a step with responseSeconds > 0. */
  autoStartCountdown?: boolean;
  /** Called once the countdown ends or the learner finishes early to reveal the answer. */
  onAnswerReady?: () => void;
  /** Called when the learner asks to hide the answer and try saying it aloud again. */
  onHideAnswer?: () => void;
  /** Whether the parent card is currently showing the answer. */
  answerRevealed?: boolean;
  /** Interrupt active countdown/speech when the document moves to background (default true). */
  interruptOnBackground?: boolean;
  appearance?: 'light' | 'dark';
}

function phaseSummaryText(state: SpeakPracticeState): string {
  switch (state.phase) {
    case 'ready':
      return state.responseSeconds > 0
        ? `声に出して答えてから、答えを見てください（目安：${state.responseSeconds}秒）。`
        : '声に出して答えてから、答えを見てください（制限時間なし）。';
    case 'counting-down':
      return '制限時間内に声に出して答えてください';
    case 'stopped':
      return 'カウントダウンを停止しました（答えはまだ開いていません）';
    case 'interrupted':
      return state.answerReady
        ? '読み上げが中断されました（答えの確認と自己評価は続けられます）'
        : '発話練習が中断されました（完了・回答として記録していません）';
    case 'answer-ready':
      if (state.outcome === 'in-time') {
        return '時間内に応答できました。答えと音声を確認して自己評価してください';
      }
      if (state.outcome === 'timed-out') {
        return '時間になりました。答えと音声を確認して自己評価してください';
      }
      return '答えを確認し、必要なら音声を聞いて自己評価してください';
    case 'speaking':
      return `端末の音声で答えを読み上げ中（${state.lang}）`;
    case 'speech-blocked':
      return '自動読み上げが制限されました。下のボタンから手動で聞けます';
    case 'speech-error':
      return '音声を読み上げられませんでした（答えの確認と自己評価は続けられます）';
  }
}

function formatRateLabel(rate: number): string {
  return `${rate}x`;
}

/**
 * Interactive Hozo speaking drill control group for `speak` activities:
 * answer aloud within the countdown, reveal and listen with a local device
 * voice, then self-rate.
 */
export function SpeakPractice({
  content,
  item,
  activity,
  speechAdapter,
  timer,
  autoStartCountdown = false,
  onAnswerReady,
  onHideAnswer,
  answerRevealed = false,
  interruptOnBackground = true,
  appearance = 'light',
}: SpeakPracticeProps) {
  const defaultSpeechAdapter = useMemo(() => createBrowserSpeechAdapter(), []);
  const effectiveAdapter =
    speechAdapter !== undefined ? speechAdapter : defaultSpeechAdapter;

  const stepInput = useMemo<SpeakPracticeStepInput>(
    () => ({
      packageId: content.packageId,
      revision: content.revision,
      itemId: item.itemId,
      answer: item.answer,
      activity,
    }),
    [content.packageId, content.revision, item.itemId, item.answer, activity]
  );

  const stepIdentityKey = useMemo(
    () =>
      JSON.stringify([
        content.packageId,
        content.revision,
        item.itemId,
        activity.activityId,
      ]),
    [content.packageId, content.revision, item.itemId, activity.activityId]
  );

  const onAnswerReadyRef = useRef(onAnswerReady);
  onAnswerReadyRef.current = onAnswerReady;

  const onHideAnswerRef = useRef(onHideAnswer);
  onHideAnswerRef.current = onHideAnswer;

  const autoStartRef = useRef(autoStartCountdown);
  autoStartRef.current = autoStartCountdown;

  const preferencesRef = useRef({
    speechRate: 1,
    autoSpeakOnReveal: true,
  });

  const controllerRef = useRef<SpeakPracticeController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new SpeakPracticeController({
      step: stepInput,
      speechAdapter: effectiveAdapter,
      timer,
      initialSpeechRate: preferencesRef.current.speechRate,
      initialAutoSpeakOnReveal: preferencesRef.current.autoSpeakOnReveal,
      autoStartCountdown: false,
      onAnswerReady: () => onAnswerReadyRef.current?.(),
      onHideAnswer: () => onHideAnswerRef.current?.(),
    });
  }

  const [state, setState] = useState<SpeakPracticeState>(() =>
    controllerRef.current!.getState()
  );

  // StrictMode-safe subscription, initial auto-start, and disposal lifecycle.
  useEffect(() => {
    let controller = controllerRef.current;
    if (!controller) {
      controller = new SpeakPracticeController({
        step: stepInput,
        speechAdapter: effectiveAdapter,
        timer,
        initialSpeechRate: preferencesRef.current.speechRate,
        initialAutoSpeakOnReveal: preferencesRef.current.autoSpeakOnReveal,
        autoStartCountdown: false,
        onAnswerReady: () => onAnswerReadyRef.current?.(),
        onHideAnswer: () => onHideAnswerRef.current?.(),
      });
      controllerRef.current = controller;
      setState(controller.getState());
    }
    const unsubscribe = controller.subscribe(nextState => {
      preferencesRef.current = {
        speechRate: nextState.speechRate,
        autoSpeakOnReveal: nextState.autoSpeakOnReveal,
      };
      setState(nextState);
    });
    if (
      autoStartRef.current &&
      !answerRevealed &&
      controller.getState().phase === 'ready' &&
      controller.getState().responseSeconds > 0
    ) {
      controller.startCountdown();
    }
    return () => {
      unsubscribe();
      controller.dispose();
      controllerRef.current = null;
    };
    // Intentionally tied to mount/unmount and timer instance; host/step sync runs below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timer]);

  useEffect(() => {
    controllerRef.current?.updateHost({ speechAdapter: effectiveAdapter });
  }, [effectiveAdapter]);

  const loadedStepKeyRef = useRef(stepIdentityKey);
  useEffect(() => {
    if (loadedStepKeyRef.current === stepIdentityKey) {
      return;
    }
    loadedStepKeyRef.current = stepIdentityKey;
    controllerRef.current?.loadStep(stepInput, {
      autoStart: autoStartRef.current,
    });
  }, [stepIdentityKey, stepInput]);

  useEffect(() => {
    controllerRef.current?.syncAnswerRevealed(answerRevealed);
  }, [answerRevealed]);

  useEffect(() => {
    if (!interruptOnBackground || typeof document === 'undefined') {
      return;
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        controllerRef.current?.interrupt(
          '画面がバックグラウンドに移行したため発話練習を中断しました'
        );
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [interruptOnBackground]);

  const dark = appearance === 'dark';

  const primaryButtonClass = dark
    ? 'min-h-11 rounded-xl bg-accent-night px-4 py-2.5 text-sm font-semibold text-on-accent-night hover:bg-accent-hover-night disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
    : 'min-h-11 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

  const secondaryButtonClass = dark
    ? 'min-h-11 rounded-xl border border-line-night bg-surface-night px-3.5 py-2 text-sm font-semibold text-ink-night disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
    : 'min-h-11 rounded-xl border border-line bg-surface px-3.5 py-2 text-sm font-semibold text-ink disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

  const selectedChipClass = dark
    ? 'min-h-11 rounded-lg bg-accent-night px-3 py-2 text-xs font-semibold text-on-accent-night focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
    : 'min-h-11 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

  const unselectedChipClass = dark
    ? 'min-h-11 rounded-lg border border-line-night bg-surface-night px-3 py-2 text-xs font-semibold text-ink-night disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
    : 'min-h-11 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-semibold text-ink disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

  const mutedTextClass = dark
    ? 'text-xs text-muted-night'
    : 'text-xs text-muted';

  const remainingSeconds = Math.ceil(state.remainingMs / 1000);
  const canRetrySpeech =
    state.phase === 'speech-blocked' || state.phase === 'speech-error';

  return (
    <View
      role='group'
      accessibilityLabel='発話練習コントロール'
      className={
        dark
          ? 'flex w-full min-w-0 flex-col gap-4 rounded-xl border border-line-night bg-inset-night p-4 text-ink-night'
          : 'flex w-full min-w-0 flex-col gap-4 rounded-xl border border-line bg-inset p-4 text-ink'
      }
    >
      <View className='flex flex-col gap-1'>
        <Heading
          level={4}
          className={
            dark
              ? 'text-sm font-semibold text-muted-night'
              : 'text-sm font-semibold text-muted'
          }
        >
          声に出して練習（{state.lang}）
        </Heading>
        <Text role='status' className='text-sm font-medium'>
          {phaseSummaryText(state)}
        </Text>
        {state.phase === 'counting-down' && (
          <Text className={mutedTextClass}>
            残り時間：{remainingSeconds}秒（目安：{state.responseSeconds}秒）
          </Text>
        )}
        {state.phase === 'interrupted' && state.interruptionReason && (
          <Text className={mutedTextClass}>{state.interruptionReason}</Text>
        )}
        {state.phase === 'speech-blocked' && (
          <Text className={mutedTextClass}>
            ブラウザの自動再生制限により自動読み上げできませんでした。
          </Text>
        )}
        {state.phase === 'speech-error' && state.speechError && (
          <Text className={mutedTextClass}>
            詳細：{state.speechError.message}
          </Text>
        )}
      </View>

      <View className='flex flex-row flex-wrap gap-2'>
        {(state.phase === 'ready' || state.phase === 'stopped') &&
          (state.responseSeconds > 0 ? (
            <Button
              className={primaryButtonClass}
              onPress={() => controllerRef.current?.startCountdown()}
            >
              開始（{state.responseSeconds}秒で声に出す）
            </Button>
          ) : (
            <Button
              className={primaryButtonClass}
              onPress={() => controllerRef.current?.finishInTime()}
            >
              言えた・答えを見る
            </Button>
          ))}

        {state.phase === 'counting-down' && (
          <>
            <Button
              className={primaryButtonClass}
              onPress={() => controllerRef.current?.finishInTime()}
            >
              言えた・答えを見る
            </Button>
            <Button
              className={secondaryButtonClass}
              onPress={() => controllerRef.current?.stop()}
            >
              停止
            </Button>
          </>
        )}

        {state.phase === 'interrupted' && !state.answerReady && (
          <Button
            className={primaryButtonClass}
            onPress={() => controllerRef.current?.startCountdown()}
          >
            最初からやり直す
          </Button>
        )}

        {state.phase === 'speaking' && (
          <>
            <Button
              className={secondaryButtonClass}
              onPress={() => controllerRef.current?.stop()}
            >
              読み上げを停止
            </Button>
            <Button
              className={secondaryButtonClass}
              onPress={() => controllerRef.current?.retryAloud()}
            >
              もう一度声に出す
            </Button>
          </>
        )}

        {(state.phase === 'answer-ready' ||
          canRetrySpeech ||
          (state.phase === 'interrupted' && state.answerReady)) && (
          <>
            <Button
              className={primaryButtonClass}
              onPress={() => controllerRef.current?.speakAnswer()}
            >
              {canRetrySpeech ? '読み上げを再試行' : '答えを聞く'}
            </Button>
            <Button
              className={secondaryButtonClass}
              onPress={() => controllerRef.current?.retryAloud()}
            >
              もう一度声に出す
            </Button>
          </>
        )}
      </View>

      <View className='flex flex-row flex-wrap items-center gap-2'>
        <Button
          className={
            state.autoSpeakOnReveal ? selectedChipClass : unselectedChipClass
          }
          aria-pressed={state.autoSpeakOnReveal}
          onPress={() =>
            controllerRef.current?.setAutoSpeakOnReveal(
              !state.autoSpeakOnReveal
            )
          }
        >
          {state.autoSpeakOnReveal
            ? '答え表示時に自動読み上げ：オン'
            : '答え表示時に自動読み上げ：オフ'}
        </Button>
      </View>

      <View className='flex flex-col gap-3'>
        <View
          role='group'
          accessibilityLabel='読み上げ速度'
          className='flex flex-row flex-wrap items-center gap-2'
        >
          <Text className={mutedTextClass}>読み上げ速度</Text>
          {SPEAK_RATE_PRESETS.map(rate => {
            const active = state.speechRate === rate;
            return (
              <Button
                key={rate}
                className={active ? selectedChipClass : unselectedChipClass}
                aria-pressed={active}
                accessibilityLabel={`読み上げ速度 ${formatRateLabel(rate)}`}
                onPress={() => controllerRef.current?.setSpeechRate(rate)}
              >
                {formatRateLabel(rate)}
              </Button>
            );
          })}
        </View>

        <View
          role='group'
          accessibilityLabel='制限時間'
          className='flex flex-row flex-wrap items-center gap-2'
        >
          <Text className={mutedTextClass}>
            制限時間：
            {state.responseSeconds > 0
              ? `${state.responseSeconds}秒`
              : '制限なし'}
          </Text>
          <Button
            className={unselectedChipClass}
            disabled={state.responseSeconds <= SPEAK_WAIT_SECONDS_MIN}
            accessibilityLabel='制限時間を1秒減らす'
            onPress={() => controllerRef.current?.stepResponseSeconds(-1)}
          >
            -1秒
          </Button>
          <Button
            className={unselectedChipClass}
            disabled={state.responseSeconds >= SPEAK_WAIT_SECONDS_MAX}
            accessibilityLabel='制限時間を1秒増やす'
            onPress={() => controllerRef.current?.stepResponseSeconds(1)}
          >
            +1秒
          </Button>
          <Button
            className={unselectedChipClass}
            disabled={state.responseSeconds === SPEAK_WAIT_SECONDS_MIN}
            accessibilityLabel='制限時間を制限なしにする'
            onPress={() => controllerRef.current?.setResponseSeconds(0)}
          >
            制限なし
          </Button>
        </View>
      </View>
    </View>
  );
}
