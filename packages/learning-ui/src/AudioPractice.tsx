import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Heading, Text, View } from '@hozo/core';
import type { AnyContentItem, AnyContentPackage } from '@ankiniki/shared';
import {
  AUDIO_PLAYBACK_RATE_PRESETS,
  AUDIO_WAIT_SECONDS_MAX,
  AUDIO_WAIT_SECONDS_MIN,
  AudioPracticeController,
  type AudioAssetResolver,
  type AudioPlaybackAdapter,
  type AudioPracticeState,
  type AudioPracticeStepInput,
  type AudioResponseActivity,
  type AudioTimerScheduler,
} from '@ankiniki/learning';
import { useHozoAudioAdapter } from './HozoAudioAdapter';

export interface AudioPracticeProps {
  content: Pick<
    AnyContentPackage,
    'packageId' | 'revision' | 'title' | 'assets'
  >;
  item: AnyContentItem;
  activity: AudioResponseActivity;
  /** Resolves a validated audio asset to a playable URL/URI (or null if unavailable). */
  resolveAssetSrc?: AudioAssetResolver;
  /** Optional custom playback adapter. Defaults to `@hozo/media/audio`. */
  audioAdapter?: AudioPlaybackAdapter;
  /** Optional custom timer scheduler for deterministic tests. */
  timer?: AudioTimerScheduler;
  /** Initial/controlled audio-first setting (hides prompt text until reveal or toggle). */
  audioFirst?: boolean;
  onAudioFirstChange?: (audioFirst: boolean) => void;
  /** Controlled/notified per-step prompt text visibility while audioFirst is on. */
  promptTextVisible?: boolean;
  onPromptTextVisibleChange?: (visible: boolean) => void;
  /** Fired once the response wait finishes or the learner skips straight to answer. */
  onAnswerReady?: () => void;
  /** Whether the parent card is currently showing the answer. */
  answerRevealed?: boolean;
  /** Interrupt active playback/wait if the document moves to background (default true). */
  interruptOnBackground?: boolean;
  appearance?: 'light' | 'dark';
}

const defaultMissingResolver: AudioAssetResolver = () => null;

function phaseSummaryText(state: AudioPracticeState): string {
  switch (state.phase) {
    case 'idle':
      return '問題音声を再生して声に出して応答できます';
    case 'loading':
      return state.activeClipRole === 'answer'
        ? '模範音声を読み込んでいます'
        : '問題音声を読み込んでいます';
    case 'playing-prompt':
      return '問題音声を再生中';
    case 'waiting-response':
      return '声に出して応答してください';
    case 'answer-ready':
      return state.hasModelAudio
        ? '応答待ちが完了しました。答えと模範音声を確認できます'
        : '応答待ちが完了しました。答えを確認して自己評価してください';
    case 'playing-model':
      return '模範音声を再生中';
    case 'stopped':
      return '音声練習を停止しました（この項目は未完了です）';
    case 'interrupted':
      return '音声練習が中断されました（完了・回答として記録していません）';
    case 'autoplay-blocked':
      return 'ブラウザの自動再生制限により再生できませんでした';
    case 'error':
      switch (state.error?.kind) {
        case 'missing-asset':
          return '音声ファイルが見つからないため開始できません';
        case 'unsupported-format':
          return 'この環境では未対応の音声形式です';
        case 'rate-rejected':
          return '指定した再生速度はこの環境で利用できませんでした';
        case 'load-failed':
          return '音声ファイルの読み込みに失敗しました';
        default:
          return '音声を再生できませんでした';
      }
  }
}

function formatRateLabel(rate: number): string {
  return `${rate}x`;
}

/**
 * Interactive Hozo audio drill control group for `audio-response` activities.
 * Coordinates playback, spoken-response wait, repeat/stop/retry, playback
 * speed, adjustable wait duration, audio-first mode, and interruption/error
 * recovery without coupling UI primitives to a specific platform engine.
 */
export function AudioPractice({
  content,
  item,
  activity,
  resolveAssetSrc,
  audioAdapter,
  timer,
  audioFirst,
  onAudioFirstChange,
  promptTextVisible,
  onPromptTextVisibleChange,
  onAnswerReady,
  answerRevealed = false,
  interruptOnBackground = true,
  appearance = 'light',
}: AudioPracticeProps) {
  const hozoAudio = useHozoAudioAdapter();
  const effectiveAdapter = audioAdapter ?? hozoAudio.adapter;
  const effectiveResolver = resolveAssetSrc ?? defaultMissingResolver;

  const stepInput = useMemo<AudioPracticeStepInput>(
    () => ({
      packageId: content.packageId,
      revision: content.revision,
      itemId: item.itemId,
      activity,
      assets: content.assets,
    }),
    [content.packageId, content.revision, item.itemId, activity, content.assets]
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

  const onPromptTextVisibleChangeRef = useRef(onPromptTextVisibleChange);
  onPromptTextVisibleChangeRef.current = onPromptTextVisibleChange;

  const preferencesRef = useRef({
    playbackRate: 1,
    audioFirst: audioFirst ?? false,
  });

  const controllerRef = useRef<AudioPracticeController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new AudioPracticeController({
      step: stepInput,
      adapter: effectiveAdapter,
      resolveAssetSrc: effectiveResolver,
      timer,
      initialPlaybackRate: preferencesRef.current.playbackRate,
      initialAudioFirst: preferencesRef.current.audioFirst,
      onAnswerReady: () => onAnswerReadyRef.current?.(),
    });
  }

  const [state, setState] = useState<AudioPracticeState>(() =>
    controllerRef.current!.getState()
  );

  // StrictMode-safe subscription and disposal lifecycle.
  useEffect(() => {
    let controller = controllerRef.current;
    if (!controller) {
      controller = new AudioPracticeController({
        step: stepInput,
        adapter: effectiveAdapter,
        resolveAssetSrc: effectiveResolver,
        timer,
        initialPlaybackRate: preferencesRef.current.playbackRate,
        initialAudioFirst: preferencesRef.current.audioFirst,
        onAnswerReady: () => onAnswerReadyRef.current?.(),
      });
      controllerRef.current = controller;
      setState(controller.getState());
    }
    const unsubscribe = controller.subscribe(nextState => {
      preferencesRef.current = {
        playbackRate: nextState.playbackRate,
        audioFirst: nextState.audioFirst,
      };
      setState(nextState);
    });
    return () => {
      unsubscribe();
      controller.dispose();
      controllerRef.current = null;
    };
    // Intentionally tied to mount/unmount and timer instance; host/step updates sync below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timer]);

  useEffect(() => {
    controllerRef.current?.updateHost({
      adapter: effectiveAdapter,
      resolveAssetSrc: effectiveResolver,
    });
  }, [effectiveAdapter, effectiveResolver]);

  const loadedStepKeyRef = useRef(stepIdentityKey);
  useEffect(() => {
    if (loadedStepKeyRef.current === stepIdentityKey) {
      return;
    }
    loadedStepKeyRef.current = stepIdentityKey;
    controllerRef.current?.loadStep(stepInput);
    onPromptTextVisibleChangeRef.current?.(false);
  }, [stepIdentityKey, stepInput]);

  useEffect(() => {
    if (audioFirst !== undefined) {
      controllerRef.current?.setAudioFirst(audioFirst);
    }
  }, [audioFirst]);

  useEffect(() => {
    if (promptTextVisible !== undefined) {
      controllerRef.current?.setPromptTextRevealed(promptTextVisible);
    }
  }, [promptTextVisible]);

  useEffect(() => {
    if (!interruptOnBackground || typeof document === 'undefined') {
      return;
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        controllerRef.current?.interrupt(
          '画面がバックグラウンドに移行したため音声練習を中断しました'
        );
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [interruptOnBackground]);

  const dark = appearance === 'dark';
  const isActive =
    state.phase === 'loading' ||
    state.phase === 'playing-prompt' ||
    state.phase === 'waiting-response' ||
    state.phase === 'playing-model';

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

  const handleToggleAudioFirst = () => {
    const next = !state.audioFirst;
    controllerRef.current?.setAudioFirst(next);
    onAudioFirstChange?.(next);
    if (next) {
      onPromptTextVisibleChange?.(false);
    }
  };

  const handleTogglePromptText = () => {
    const next = !state.promptTextRevealed;
    controllerRef.current?.setPromptTextRevealed(next);
    onPromptTextVisibleChange?.(next);
  };

  const remainingSeconds = Math.ceil(state.remainingWaitMs / 1000);
  const canRetryCurrentClip =
    state.lastClipRole === 'answer' ? state.canPlayModel : state.canPlayPrompt;

  return (
    <View
      role='group'
      accessibilityLabel='音声練習コントロール'
      className={
        dark
          ? 'flex w-full min-w-0 flex-col gap-4 rounded-xl border border-line-night bg-inset-night p-4 text-ink-night'
          : 'flex w-full min-w-0 flex-col gap-4 rounded-xl border border-line bg-inset p-4 text-ink'
      }
    >
      {!audioAdapter ? hozoAudio.playerNode : null}

      <View className='flex flex-col gap-1'>
        <Heading
          level={4}
          className={
            dark
              ? 'text-sm font-semibold text-muted-night'
              : 'text-sm font-semibold text-muted'
          }
        >
          音声練習
        </Heading>
        <Text role='status' className='text-sm font-medium'>
          {phaseSummaryText(state)}
        </Text>
        {state.phase === 'waiting-response' && (
          <Text className={mutedTextClass}>
            残り応答待ち：{remainingSeconds}秒（設定：{state.responseSeconds}
            秒）
          </Text>
        )}
        {state.phase === 'interrupted' && state.interruptionReason && (
          <Text className={mutedTextClass}>{state.interruptionReason}</Text>
        )}
        {state.phase === 'autoplay-blocked' && (
          <Text className={mutedTextClass}>
            下の「再生を再試行」ボタンから手動で開始できます。この項目は未完了のまま保持されています。
          </Text>
        )}
        {state.phase === 'error' && state.error && (
          <Text className={mutedTextClass}>
            詳細：{state.error.message}（完了として記録していません）
          </Text>
        )}
        {state.modelAudioError && state.canPlayPrompt && (
          <Text className={mutedTextClass}>
            模範音声は利用できません：{state.modelAudioError.message}
          </Text>
        )}
      </View>

      <View className='flex flex-row flex-wrap gap-2'>
        {state.phase === 'idle' && (
          <Button
            className={primaryButtonClass}
            disabled={!state.canPlayPrompt}
            onPress={() => controllerRef.current?.startPrompt()}
          >
            問題音声を再生
          </Button>
        )}

        {isActive && (
          <>
            <Button
              className={secondaryButtonClass}
              onPress={() => controllerRef.current?.stop()}
            >
              停止
            </Button>
            <Button
              className={secondaryButtonClass}
              disabled={!state.canPlayPrompt}
              onPress={() => controllerRef.current?.repeatPrompt()}
            >
              最初から再生
            </Button>
            {state.phase === 'waiting-response' && (
              <Button
                className={primaryButtonClass}
                onPress={() => controllerRef.current?.skipWaitToAnswer()}
              >
                すぐ答えを見る
              </Button>
            )}
          </>
        )}

        {state.phase === 'answer-ready' && (
          <>
            <Button
              className={secondaryButtonClass}
              disabled={!state.canPlayPrompt}
              onPress={() => controllerRef.current?.repeatPrompt()}
            >
              問題音声をもう一度聞く
            </Button>
            {state.hasModelAudio && (
              <Button
                className={primaryButtonClass}
                disabled={!state.canPlayModel}
                onPress={() => controllerRef.current?.playModelAudio()}
              >
                模範音声を再生
              </Button>
            )}
          </>
        )}

        {state.phase === 'stopped' && (
          <Button
            className={primaryButtonClass}
            disabled={!state.canPlayPrompt}
            onPress={() => controllerRef.current?.startPrompt()}
          >
            問題音声を再生
          </Button>
        )}

        {state.phase === 'interrupted' && (
          <Button
            className={primaryButtonClass}
            disabled={!canRetryCurrentClip}
            onPress={() => controllerRef.current?.retry()}
          >
            最初からやり直す
          </Button>
        )}

        {(state.phase === 'autoplay-blocked' || state.phase === 'error') && (
          <Button
            className={primaryButtonClass}
            disabled={!canRetryCurrentClip}
            onPress={() => controllerRef.current?.retry()}
          >
            再生を再試行
          </Button>
        )}
      </View>

      <View className='flex flex-row flex-wrap items-center gap-2'>
        <Button
          className={state.audioFirst ? selectedChipClass : unselectedChipClass}
          aria-pressed={state.audioFirst}
          onPress={handleToggleAudioFirst}
        >
          {state.audioFirst ? '音声先行：オン' : '音声先行：オフ'}
        </Button>
        {state.audioFirst && !answerRevealed && (
          <Button
            className={unselectedChipClass}
            aria-pressed={state.promptTextRevealed}
            onPress={handleTogglePromptText}
          >
            {state.promptTextRevealed ? '問題文を隠す' : '問題文を表示'}
          </Button>
        )}
      </View>

      <View className='flex flex-col gap-3'>
        <View
          role='group'
          accessibilityLabel='再生速度'
          className='flex flex-row flex-wrap items-center gap-2'
        >
          <Text className={mutedTextClass}>再生速度</Text>
          {AUDIO_PLAYBACK_RATE_PRESETS.map(rate => {
            const active = state.playbackRate === rate;
            return (
              <Button
                key={rate}
                className={active ? selectedChipClass : unselectedChipClass}
                aria-pressed={active}
                accessibilityLabel={`再生速度 ${formatRateLabel(rate)}`}
                onPress={() => controllerRef.current?.setPlaybackRate(rate)}
              >
                {formatRateLabel(rate)}
              </Button>
            );
          })}
        </View>

        <View
          role='group'
          accessibilityLabel='応答待ち時間'
          className='flex flex-row flex-wrap items-center gap-2'
        >
          <Text className={mutedTextClass}>
            応答待ち：{state.responseSeconds}秒
          </Text>
          <Button
            className={unselectedChipClass}
            disabled={state.responseSeconds <= AUDIO_WAIT_SECONDS_MIN}
            accessibilityLabel='応答待ち時間を1秒減らす'
            onPress={() => controllerRef.current?.stepResponseSeconds(-1)}
          >
            -1秒
          </Button>
          <Button
            className={unselectedChipClass}
            disabled={state.responseSeconds >= AUDIO_WAIT_SECONDS_MAX}
            accessibilityLabel='応答待ち時間を1秒増やす'
            onPress={() => controllerRef.current?.stepResponseSeconds(1)}
          >
            +1秒
          </Button>
          <Button
            className={unselectedChipClass}
            disabled={state.responseSeconds === AUDIO_WAIT_SECONDS_MIN}
            accessibilityLabel='応答待ち時間を0秒にする'
            onPress={() => controllerRef.current?.setResponseSeconds(0)}
          >
            0秒
          </Button>
        </View>
      </View>
    </View>
  );
}
