import {
  contentActivityKey,
  type AnyContentPackage,
  type ContentActivity,
} from '@ankiniki/shared';

export type AudioResponseActivity = Extract<
  ContentActivity,
  { kind: 'audio-response' }
>;

export type AudioContentAsset = AnyContentPackage['assets'][number];

export type AudioClipRole = 'prompt' | 'answer';

/**
 * Shared audible playback speed bounds matching @hozo/media (0.25-2 inclusive).
 */
export const AUDIO_PLAYBACK_RATE_MIN = 0.25;
export const AUDIO_PLAYBACK_RATE_MAX = 2;
export const AUDIO_PLAYBACK_RATE_PRESETS = [0.75, 1, 1.25, 1.5] as const;

export const AUDIO_WAIT_SECONDS_MIN = 0;
export const AUDIO_WAIT_SECONDS_MAX = 60;
export const AUDIO_WAIT_TICK_MS = 250;

export type AudioPracticePhase =
  | 'idle'
  | 'loading'
  | 'playing-prompt'
  | 'waiting-response'
  | 'answer-ready'
  | 'playing-model'
  | 'stopped'
  | 'interrupted'
  | 'autoplay-blocked'
  | 'error';

export type AudioPlaybackErrorKind =
  | 'missing-asset'
  | 'unsupported-format'
  | 'autoplay-blocked'
  | 'load-failed'
  | 'playback-failed'
  | 'rate-rejected';

export interface AudioPlaybackError {
  kind: AudioPlaybackErrorKind;
  message: string;
  clipRole: AudioClipRole;
  assetId?: string;
  src?: string;
}

export interface AudioAssetResolutionContext {
  packageId: string;
  revision: number;
}

/**
 * Host-supplied resolver mapping a validated lesson audio asset to a playable
 * URL/URI for the current host, or null if unavailable.
 */
export type AudioAssetResolver = (
  asset: AudioContentAsset,
  context: AudioAssetResolutionContext
) => string | null;

export interface AudioPlaybackRequest {
  runId: number;
  stepKey: string;
  clipRole: AudioClipRole;
  asset: AudioContentAsset;
  src: string;
  playbackRate: number;
}

export interface AudioPlaybackListener {
  /** Fired only after the engine observably begins playback. */
  onPlaying: (runId: number) => void;
  /** Fired only on terminal playback completion, not stop or error. */
  onEnded: (runId: number) => void;
  /** Fired when an OS/background/external interruption halts active playback. */
  onInterrupted: (runId: number, reason?: string) => void;
  /** Fired on load failure, autoplay denial, rate rejection, or playback failure. */
  onError: (runId: number, error: AudioPlaybackError) => void;
}

export interface AudioPlaybackSession {
  stop(): void;
  setPlaybackRate?(rate: number): void;
}

/**
 * Pluggable host playback adapter contract. Web/Tauri can back this with
 * @hozo/media/audio, tests can supply deterministic stubs, and future native
 * hosts can bind platform audio sessions without coupling UI state to an engine.
 */
export interface AudioPlaybackAdapter {
  readonly name: string;
  canPlayMediaType?(mediaType: AudioContentAsset['mediaType']): boolean;
  play(
    request: AudioPlaybackRequest,
    listener: AudioPlaybackListener
  ): AudioPlaybackSession;
}

export interface AudioTimerScheduler {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export const defaultAudioTimerScheduler: AudioTimerScheduler = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: handle =>
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface AudioPracticeStepInput {
  packageId: string;
  revision: number;
  itemId: string;
  activity: AudioResponseActivity;
  assets: ReadonlyArray<AudioContentAsset>;
}

export interface AudioPracticeState {
  stepKey: string;
  packageId: string;
  revision: number;
  itemId: string;
  activityId: string;
  phase: AudioPracticePhase;
  activeClipRole: AudioClipRole | null;
  lastClipRole: AudioClipRole;
  /** Monotonic generation token guarding against stale engine events and timers. */
  runId: number;
  playbackRate: number;
  responseSeconds: number;
  remainingWaitMs: number;
  waitTotalMs: number;
  /** Session preference: hide prompt text until answer reveal or explicit toggle. */
  audioFirst: boolean;
  /** Per-step user override to inspect prompt text while audioFirst is enabled. */
  promptTextRevealed: boolean;
  /** True only after response wait completes or user explicitly skips to answer. */
  answerReady: boolean;
  hasModelAudio: boolean;
  canPlayPrompt: boolean;
  canPlayModel: boolean;
  promptAssetId: string;
  answerAssetId?: string;
  interruptionReason?: string;
  error: AudioPlaybackError | null;
  modelAudioError: AudioPlaybackError | null;
}

export interface ResolvedAudioStepAssets {
  promptAsset: AudioContentAsset | null;
  promptSrc: string | null;
  promptError: AudioPlaybackError | null;
  answerAsset: AudioContentAsset | null;
  answerSrc: string | null;
  modelAudioError: AudioPlaybackError | null;
}

export interface AudioPracticeControllerOptions {
  step: AudioPracticeStepInput;
  adapter: AudioPlaybackAdapter;
  resolveAssetSrc: AudioAssetResolver;
  timer?: AudioTimerScheduler;
  tickIntervalMs?: number;
  initialPlaybackRate?: number;
  initialAudioFirst?: boolean;
  onAnswerReady?: (state: AudioPracticeState) => void;
}

export type AudioPracticeStateListener = (state: AudioPracticeState) => void;

export function assertValidPlaybackRate(rate: number): number {
  if (
    !Number.isFinite(rate) ||
    rate < AUDIO_PLAYBACK_RATE_MIN ||
    rate > AUDIO_PLAYBACK_RATE_MAX
  ) {
    throw new RangeError(
      `Playback rate must be finite and between ${AUDIO_PLAYBACK_RATE_MIN} and ${AUDIO_PLAYBACK_RATE_MAX}`
    );
  }
  return rate;
}

export function assertValidResponseSeconds(seconds: number): number {
  if (
    !Number.isFinite(seconds) ||
    seconds < AUDIO_WAIT_SECONDS_MIN ||
    seconds > AUDIO_WAIT_SECONDS_MAX
  ) {
    throw new RangeError(
      `Response wait must be finite and between ${AUDIO_WAIT_SECONDS_MIN} and ${AUDIO_WAIT_SECONDS_MAX} seconds`
    );
  }
  return seconds;
}

export function clampResponseSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) {
    return AUDIO_WAIT_SECONDS_MIN;
  }
  return Math.min(
    AUDIO_WAIT_SECONDS_MAX,
    Math.max(AUDIO_WAIT_SECONDS_MIN, Math.round(seconds * 10) / 10)
  );
}

export function createBaseUrlAudioAssetResolver(
  baseUrl?: string
): AudioAssetResolver {
  return asset => {
    if (!baseUrl) {
      return asset.path;
    }
    const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    return `${normalizedBase}${asset.path}`;
  };
}

export function isAutoplayDeniedCause(cause: unknown): boolean {
  if (cause instanceof Error) {
    if (cause.name === 'NotAllowedError') {
      return true;
    }
    if (
      /notallowed|autoplay|user gesture|user didn't interact|interaction/i.test(
        cause.message
      )
    ) {
      return true;
    }
  }
  if (typeof cause === 'string') {
    return /notallowed|autoplay|user gesture|interaction/i.test(cause);
  }
  return false;
}

export function classifyPlaybackError(
  cause: unknown,
  fallbackKind: AudioPlaybackErrorKind,
  context: { clipRole: AudioClipRole; assetId?: string; src?: string }
): AudioPlaybackError {
  const message = cause instanceof Error ? cause.message : String(cause);
  const kind = isAutoplayDeniedCause(cause) ? 'autoplay-blocked' : fallbackKind;
  return {
    kind,
    message:
      message.trim().length > 0 ? message : 'Audio playback could not start',
    clipRole: context.clipRole,
    ...(context.assetId !== undefined ? { assetId: context.assetId } : {}),
    ...(context.src !== undefined ? { src: context.src } : {}),
  };
}

export function resolveAudioStepAssets(
  step: AudioPracticeStepInput,
  resolveAssetSrc: AudioAssetResolver,
  adapter?: Pick<AudioPlaybackAdapter, 'canPlayMediaType'>
): ResolvedAudioStepAssets {
  const context: AudioAssetResolutionContext = {
    packageId: step.packageId,
    revision: step.revision,
  };

  const resolveClip = (
    assetId: string,
    clipRole: AudioClipRole
  ): {
    asset: AudioContentAsset | null;
    src: string | null;
    error: AudioPlaybackError | null;
  } => {
    const asset = step.assets.find(item => item.assetId === assetId) ?? null;
    if (!asset) {
      return {
        asset: null,
        src: null,
        error: {
          kind: 'missing-asset',
          clipRole,
          assetId,
          message: `Audio asset "${assetId}" is missing from the lesson manifest`,
        },
      };
    }

    let resolved: string | null;
    try {
      resolved = resolveAssetSrc(asset, context);
    } catch (cause) {
      return {
        asset,
        src: null,
        error: {
          kind: 'missing-asset',
          clipRole,
          assetId: asset.assetId,
          message: cause instanceof Error ? cause.message : String(cause),
        },
      };
    }

    if (!resolved || !resolved.trim()) {
      return {
        asset,
        src: null,
        error: {
          kind: 'missing-asset',
          clipRole,
          assetId: asset.assetId,
          message: `Audio asset "${asset.assetId}" could not be resolved to a playable source`,
        },
      };
    }

    if (
      adapter?.canPlayMediaType &&
      !adapter.canPlayMediaType(asset.mediaType)
    ) {
      return {
        asset,
        src: resolved,
        error: {
          kind: 'unsupported-format',
          clipRole,
          assetId: asset.assetId,
          src: resolved,
          message: `Audio format "${asset.mediaType}" is not supported in this environment`,
        },
      };
    }

    return { asset, src: resolved, error: null };
  };

  const prompt = resolveClip(step.activity.promptAudioId, 'prompt');
  const answer = step.activity.answerAudioId
    ? resolveClip(step.activity.answerAudioId, 'answer')
    : { asset: null, src: null, error: null };

  return {
    promptAsset: prompt.asset,
    promptSrc: prompt.src,
    promptError: prompt.error,
    answerAsset: answer.asset,
    answerSrc: answer.src,
    modelAudioError: answer.error,
  };
}

/**
 * UI-agnostic state machine and cancellation coordinator for audio drills.
 * Owns playback/wait transitions, monotonic runId cancellation guards, error
 * and interruption policies, and adjustable playback speed / response wait.
 */
export class AudioPracticeController {
  private adapter: AudioPlaybackAdapter;
  private resolveAssetSrc: AudioAssetResolver;
  private readonly timer: AudioTimerScheduler;
  private readonly tickIntervalMs: number;
  private onAnswerReady?: (state: AudioPracticeState) => void;
  private readonly listeners = new Set<AudioPracticeStateListener>();

  private step: AudioPracticeStepInput;
  private resolvedAssets: ResolvedAudioStepAssets;
  private state: AudioPracticeState;
  private activeSession: AudioPlaybackSession | null = null;
  private waitTimerHandle: unknown = null;
  private runCounter = 0;
  private disposed = false;

  constructor(options: AudioPracticeControllerOptions) {
    this.adapter = options.adapter;
    this.resolveAssetSrc = options.resolveAssetSrc;
    this.timer = options.timer ?? defaultAudioTimerScheduler;
    this.tickIntervalMs = Math.max(
      10,
      options.tickIntervalMs ?? AUDIO_WAIT_TICK_MS
    );
    this.onAnswerReady = options.onAnswerReady;

    const playbackRate = assertValidPlaybackRate(
      options.initialPlaybackRate ?? 1
    );
    const audioFirst = options.initialAudioFirst ?? false;

    this.step = options.step;
    this.resolvedAssets = resolveAudioStepAssets(
      options.step,
      this.resolveAssetSrc,
      this.adapter
    );
    this.state = this.buildStepState(options.step, this.resolvedAssets, {
      playbackRate,
      audioFirst,
    });
  }

  getState(): AudioPracticeState {
    return this.state;
  }

  subscribe(listener: AudioPracticeStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setOnAnswerReady(handler?: (state: AudioPracticeState) => void): void {
    this.onAnswerReady = handler;
  }

  /**
   * Updates host bindings (resolver/adapter) without resetting an active step
   * unless pre-flight availability changed while idle/error.
   */
  updateHost(options: {
    adapter?: AudioPlaybackAdapter;
    resolveAssetSrc?: AudioAssetResolver;
  }): void {
    if (this.disposed) {
      return;
    }
    const nextAdapter = options.adapter ?? this.adapter;
    const nextResolver = options.resolveAssetSrc ?? this.resolveAssetSrc;
    const adapterChanged = nextAdapter !== this.adapter;
    const resolverChanged = nextResolver !== this.resolveAssetSrc;
    if (!adapterChanged && !resolverChanged) {
      return;
    }
    if (adapterChanged) {
      this.stopActiveResources();
      this.nextRunId();
    }
    this.adapter = nextAdapter;
    this.resolveAssetSrc = nextResolver;
    this.resolvedAssets = resolveAudioStepAssets(
      this.step,
      this.resolveAssetSrc,
      this.adapter
    );

    const canPlayPrompt = this.resolvedAssets.promptError === null;
    const canPlayModel =
      this.step.activity.answerAudioId !== undefined &&
      this.resolvedAssets.modelAudioError === null;

    if (
      adapterChanged &&
      (this.state.phase === 'loading' ||
        this.state.phase === 'playing-prompt' ||
        this.state.phase === 'waiting-response' ||
        this.state.phase === 'playing-model')
    ) {
      this.commit({
        ...this.state,
        runId: this.runCounter,
        phase: canPlayPrompt ? 'idle' : 'error',
        activeClipRole: null,
        remainingWaitMs: 0,
        waitTotalMs: 0,
        canPlayPrompt,
        canPlayModel,
        error: this.resolvedAssets.promptError,
        modelAudioError: this.resolvedAssets.modelAudioError,
      });
      return;
    }

    const shouldShowPreflightError =
      !canPlayPrompt &&
      (this.state.phase === 'idle' ||
        this.state.phase === 'stopped' ||
        this.state.phase === 'error');
    const shouldClearPreflightError =
      canPlayPrompt &&
      this.state.phase === 'error' &&
      (this.state.error?.kind === 'missing-asset' ||
        this.state.error?.kind === 'unsupported-format');

    this.commit({
      ...this.state,
      ...(shouldShowPreflightError
        ? { phase: 'error' as const, error: this.resolvedAssets.promptError }
        : {}),
      ...(shouldClearPreflightError
        ? { phase: 'idle' as const, error: null }
        : {}),
      canPlayPrompt,
      canPlayModel,
      modelAudioError: this.resolvedAssets.modelAudioError,
    });
  }

  /**
   * Switches to another item/activity, retiring any active playback and timers
   * while preserving session preferences (playbackRate and audioFirst).
   */
  loadStep(step: AudioPracticeStepInput): void {
    if (this.disposed) {
      return;
    }
    this.stopActiveResources();
    this.step = step;
    this.resolvedAssets = resolveAudioStepAssets(
      step,
      this.resolveAssetSrc,
      this.adapter
    );
    const nextState = this.buildStepState(step, this.resolvedAssets, {
      playbackRate: this.state.playbackRate,
      audioFirst: this.state.audioFirst,
    });
    this.commit(nextState);
  }

  startPrompt(): void {
    this.playClip('prompt');
  }

  repeatPrompt(): void {
    this.playClip('prompt');
  }

  playModelAudio(): void {
    if (this.disposed) {
      return;
    }
    if (!this.step.activity.answerAudioId) {
      return;
    }
    this.playClip('answer');
  }

  retry(): void {
    if (this.disposed) {
      return;
    }
    if (
      this.state.lastClipRole === 'answer' &&
      this.step.activity.answerAudioId
    ) {
      this.playClip('answer');
      return;
    }
    this.playClip('prompt');
  }

  stop(): void {
    if (this.disposed) {
      return;
    }
    const isActive =
      this.state.phase === 'loading' ||
      this.state.phase === 'playing-prompt' ||
      this.state.phase === 'waiting-response' ||
      this.state.phase === 'playing-model';
    this.stopActiveResources();
    const runId = this.nextRunId();
    if (!isActive) {
      return;
    }
    this.commit({
      ...this.state,
      runId,
      phase: 'stopped',
      activeClipRole: null,
      remainingWaitMs: 0,
      waitTotalMs: 0,
      interruptionReason: undefined,
    });
  }

  /**
   * Handles OS/background/external interruption during active playback or wait.
   * Never advances to answer-ready or records completion.
   */
  interrupt(reason: string = '外部要因により音声練習が中断されました'): void {
    if (this.disposed) {
      return;
    }
    const isActive =
      this.state.phase === 'loading' ||
      this.state.phase === 'playing-prompt' ||
      this.state.phase === 'waiting-response' ||
      this.state.phase === 'playing-model';
    if (!isActive) {
      return;
    }
    this.stopActiveResources();
    const runId = this.nextRunId();
    this.commit({
      ...this.state,
      runId,
      phase: 'interrupted',
      activeClipRole: null,
      remainingWaitMs: 0,
      waitTotalMs: 0,
      interruptionReason: reason,
    });
  }

  /**
   * Explicitly skips the remaining spoken-response countdown to reveal the
   * answer immediately. Cancels any active wait timer.
   */
  skipWaitToAnswer(): void {
    if (this.disposed || this.state.phase !== 'waiting-response') {
      return;
    }
    this.clearWaitTimer();
    const runId = this.nextRunId();
    const next: AudioPracticeState = {
      ...this.state,
      runId,
      phase: 'answer-ready',
      activeClipRole: null,
      remainingWaitMs: 0,
      waitTotalMs: 0,
      answerReady: true,
      interruptionReason: undefined,
      error: null,
    };
    this.commit(next);
    this.onAnswerReady?.(next);
  }

  setPlaybackRate(rate: number): void {
    if (this.disposed) {
      return;
    }
    const validated = assertValidPlaybackRate(rate);
    if (validated === this.state.playbackRate) {
      return;
    }
    this.commit({
      ...this.state,
      playbackRate: validated,
    });
    if (this.activeSession?.setPlaybackRate) {
      const activeRunId = this.state.runId;
      const clipRole = this.state.activeClipRole ?? this.state.lastClipRole;
      try {
        this.activeSession.setPlaybackRate(validated);
      } catch (cause) {
        this.handlePlaybackError(
          activeRunId,
          classifyPlaybackError(cause, 'rate-rejected', {
            clipRole,
            assetId:
              clipRole === 'answer'
                ? this.step.activity.answerAudioId
                : this.step.activity.promptAudioId,
          })
        );
      }
    }
  }

  setResponseSeconds(seconds: number): void {
    if (this.disposed) {
      return;
    }
    const validated = assertValidResponseSeconds(seconds);
    if (validated === this.state.responseSeconds) {
      return;
    }
    this.commit({
      ...this.state,
      responseSeconds: validated,
    });
  }

  stepResponseSeconds(deltaSeconds: number): void {
    this.setResponseSeconds(
      clampResponseSeconds(this.state.responseSeconds + deltaSeconds)
    );
  }

  setAudioFirst(audioFirst: boolean): void {
    if (this.disposed || audioFirst === this.state.audioFirst) {
      return;
    }
    this.commit({
      ...this.state,
      audioFirst,
      promptTextRevealed: audioFirst ? false : this.state.promptTextRevealed,
    });
  }

  setPromptTextRevealed(revealed: boolean): void {
    if (this.disposed || revealed === this.state.promptTextRevealed) {
      return;
    }
    this.commit({
      ...this.state,
      promptTextRevealed: revealed,
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.nextRunId();
    this.stopActiveResources();
    this.listeners.clear();
  }

  private buildStepState(
    step: AudioPracticeStepInput,
    resolved: ResolvedAudioStepAssets,
    preferences: { playbackRate: number; audioFirst: boolean }
  ): AudioPracticeState {
    const runId = this.nextRunId();
    const stepKey = contentActivityKey(
      step.packageId,
      step.itemId,
      step.activity.activityId
    );
    const canPlayPrompt = resolved.promptError === null;
    const hasModelAudio = step.activity.answerAudioId !== undefined;
    const canPlayModel = hasModelAudio && resolved.modelAudioError === null;

    return {
      stepKey,
      packageId: step.packageId,
      revision: step.revision,
      itemId: step.itemId,
      activityId: step.activity.activityId,
      phase: canPlayPrompt ? 'idle' : 'error',
      activeClipRole: null,
      lastClipRole: 'prompt',
      runId,
      playbackRate: preferences.playbackRate,
      responseSeconds: clampResponseSeconds(step.activity.responseSeconds),
      remainingWaitMs: 0,
      waitTotalMs: 0,
      audioFirst: preferences.audioFirst,
      promptTextRevealed: false,
      answerReady: false,
      hasModelAudio,
      canPlayPrompt,
      canPlayModel,
      promptAssetId: step.activity.promptAudioId,
      ...(step.activity.answerAudioId !== undefined
        ? { answerAssetId: step.activity.answerAudioId }
        : {}),
      interruptionReason: undefined,
      error: resolved.promptError,
      modelAudioError: resolved.modelAudioError,
    };
  }

  private playClip(clipRole: AudioClipRole): void {
    if (this.disposed) {
      return;
    }
    this.resolvedAssets = resolveAudioStepAssets(
      this.step,
      this.resolveAssetSrc,
      this.adapter
    );
    const asset =
      clipRole === 'prompt'
        ? this.resolvedAssets.promptAsset
        : this.resolvedAssets.answerAsset;
    const src =
      clipRole === 'prompt'
        ? this.resolvedAssets.promptSrc
        : this.resolvedAssets.answerSrc;
    const preflightError =
      clipRole === 'prompt'
        ? this.resolvedAssets.promptError
        : this.resolvedAssets.modelAudioError;

    this.stopActiveResources();
    const runId = this.nextRunId();

    if (preflightError || !asset || !src) {
      const error: AudioPlaybackError = preflightError ?? {
        kind: 'missing-asset',
        clipRole,
        assetId:
          clipRole === 'prompt'
            ? this.step.activity.promptAudioId
            : this.step.activity.answerAudioId,
        message: 'Audio asset is not available',
      };
      this.commit({
        ...this.state,
        runId,
        phase: 'error',
        activeClipRole: null,
        lastClipRole: clipRole,
        remainingWaitMs: 0,
        waitTotalMs: 0,
        canPlayPrompt: this.resolvedAssets.promptError === null,
        canPlayModel:
          this.step.activity.answerAudioId !== undefined &&
          this.resolvedAssets.modelAudioError === null,
        interruptionReason: undefined,
        error,
        modelAudioError: this.resolvedAssets.modelAudioError,
      });
      return;
    }

    this.commit({
      ...this.state,
      runId,
      phase: 'loading',
      activeClipRole: clipRole,
      lastClipRole: clipRole,
      remainingWaitMs: 0,
      waitTotalMs: 0,
      canPlayPrompt: this.resolvedAssets.promptError === null,
      canPlayModel:
        this.step.activity.answerAudioId !== undefined &&
        this.resolvedAssets.modelAudioError === null,
      interruptionReason: undefined,
      error: null,
      modelAudioError: this.resolvedAssets.modelAudioError,
    });

    const request: AudioPlaybackRequest = {
      runId,
      stepKey: this.state.stepKey,
      clipRole,
      asset,
      src,
      playbackRate: this.state.playbackRate,
    };

    const listener: AudioPlaybackListener = {
      onPlaying: eventRunId => this.handlePlaying(eventRunId),
      onEnded: eventRunId => this.handleEnded(eventRunId),
      onInterrupted: (eventRunId, reason) =>
        this.handleInterrupted(eventRunId, reason),
      onError: (eventRunId, error) =>
        this.handlePlaybackError(eventRunId, error),
    };

    let session: AudioPlaybackSession;
    try {
      session = this.adapter.play(request, listener);
    } catch (cause) {
      this.handlePlaybackError(
        runId,
        classifyPlaybackError(cause, 'playback-failed', {
          clipRole,
          assetId: asset.assetId,
          src,
        })
      );
      return;
    }

    if (
      this.disposed ||
      this.state.runId !== runId ||
      (this.state.phase !== 'loading' &&
        this.state.phase !== 'playing-prompt' &&
        this.state.phase !== 'playing-model')
    ) {
      this.safeStopSession(session);
      return;
    }
    this.activeSession = session;
  }

  private handlePlaying(runId: number): void {
    if (this.disposed || runId !== this.state.runId) {
      return;
    }
    if (this.state.phase !== 'loading') {
      return;
    }
    this.commit({
      ...this.state,
      phase:
        this.state.activeClipRole === 'answer'
          ? 'playing-model'
          : 'playing-prompt',
      error: null,
      interruptionReason: undefined,
    });
  }

  private handleEnded(runId: number): void {
    if (this.disposed || runId !== this.state.runId) {
      return;
    }
    if (this.state.phase === 'playing-prompt') {
      this.activeSession = null;
      const waitTotalMs = Math.round(this.state.responseSeconds * 1000);
      if (waitTotalMs <= 0) {
        const next: AudioPracticeState = {
          ...this.state,
          runId: this.nextRunId(),
          phase: 'answer-ready',
          activeClipRole: null,
          remainingWaitMs: 0,
          waitTotalMs: 0,
          answerReady: true,
        };
        this.commit(next);
        this.onAnswerReady?.(next);
        return;
      }
      this.startWaitTimer(waitTotalMs);
      return;
    }

    if (this.state.phase === 'playing-model') {
      this.activeSession = null;
      this.commit({
        ...this.state,
        runId: this.nextRunId(),
        phase: 'answer-ready',
        activeClipRole: null,
        remainingWaitMs: 0,
        waitTotalMs: 0,
        answerReady: true,
      });
    }
  }

  private handleInterrupted(runId: number, reason?: string): void {
    if (this.disposed || runId !== this.state.runId) {
      return;
    }
    this.interrupt(reason);
  }

  private handlePlaybackError(runId: number, error: AudioPlaybackError): void {
    if (this.disposed || runId !== this.state.runId) {
      return;
    }
    this.stopActiveResources();
    const nextRunId = this.nextRunId();
    this.commit({
      ...this.state,
      runId: nextRunId,
      phase: error.kind === 'autoplay-blocked' ? 'autoplay-blocked' : 'error',
      activeClipRole: null,
      remainingWaitMs: 0,
      waitTotalMs: 0,
      interruptionReason: undefined,
      error,
    });
  }

  private startWaitTimer(waitTotalMs: number): void {
    this.clearWaitTimer();
    const waitRunId = this.nextRunId();
    const deadline = this.timer.now() + waitTotalMs;
    this.commit({
      ...this.state,
      runId: waitRunId,
      phase: 'waiting-response',
      activeClipRole: null,
      remainingWaitMs: waitTotalMs,
      waitTotalMs,
      interruptionReason: undefined,
      error: null,
    });

    const scheduleTick = () => {
      const remaining = Math.max(0, deadline - this.timer.now());
      const delay = Math.min(this.tickIntervalMs, remaining);
      this.waitTimerHandle = this.timer.setTimeout(() => {
        this.waitTimerHandle = null;
        if (
          this.disposed ||
          this.state.runId !== waitRunId ||
          this.state.phase !== 'waiting-response'
        ) {
          return;
        }
        const nextRemaining = Math.max(0, deadline - this.timer.now());
        if (nextRemaining <= 0) {
          const next: AudioPracticeState = {
            ...this.state,
            runId: this.nextRunId(),
            phase: 'answer-ready',
            remainingWaitMs: 0,
            waitTotalMs: 0,
            answerReady: true,
          };
          this.commit(next);
          this.onAnswerReady?.(next);
          return;
        }
        this.commit({
          ...this.state,
          remainingWaitMs: nextRemaining,
        });
        scheduleTick();
      }, delay);
    };

    scheduleTick();
  }

  private nextRunId(): number {
    this.runCounter += 1;
    return this.runCounter;
  }

  private clearWaitTimer(): void {
    if (this.waitTimerHandle !== null) {
      this.timer.clearTimeout(this.waitTimerHandle);
      this.waitTimerHandle = null;
    }
  }

  private safeStopSession(session: AudioPlaybackSession): void {
    try {
      session.stop();
    } catch {
      // Stopping a retired session must not block teardown or state transitions.
    }
  }

  private stopActiveResources(): void {
    this.clearWaitTimer();
    const session = this.activeSession;
    this.activeSession = null;
    if (session) {
      this.safeStopSession(session);
    }
  }

  private commit(next: AudioPracticeState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}
