import {
  contentActivityKey,
  normalizeContentText,
  parseContentMarkdown,
  type AnyContentPackage,
  type ContentActivity,
  type ContentBlockNode,
  type ContentFieldValue,
  type ContentInlineNode,
} from '@ankiniki/shared';
import {
  defaultAudioTimerScheduler,
  type AudioTimerScheduler,
} from './audio-practice';
import { buildPracticeSteps, type SelfRating } from './session';

export type SpeakActivity = Extract<ContentActivity, { kind: 'speak' }>;

export const SPEAK_RATE_MIN = 0.5;
export const SPEAK_RATE_MAX = 2;
export const SPEAK_RATE_PRESETS = [0.75, 1, 1.25] as const;

export const SPEAK_WAIT_SECONDS_MIN = 0;
export const SPEAK_WAIT_SECONDS_MAX = 60;
export const SPEAK_WAIT_TICK_MS = 250;

export const DEFAULT_DAILY_SESSION_LIMIT = 5;

export type SpeakPracticePhase =
  | 'ready'
  | 'counting-down'
  | 'stopped'
  | 'interrupted'
  | 'answer-ready'
  | 'speaking'
  | 'speech-blocked'
  | 'speech-error';

export type SpeakPracticeOutcome = 'none' | 'in-time' | 'timed-out' | 'manual';

export type SpeechErrorKind =
  | 'unsupported'
  | 'no-voice'
  | 'not-allowed'
  | 'synthesis-failed';

export interface SpeechError {
  kind: SpeechErrorKind;
  message: string;
  lang: string;
}

export interface SpeechSpeakRequest {
  runId: number;
  stepKey: string;
  text: string;
  lang: string;
  rate: number;
}

export interface SpeechSpeakListener {
  onSpeaking?: (runId: number) => void;
  onEnded: (runId: number) => void;
  onInterrupted: (runId: number, reason?: string) => void;
  onError: (runId: number, error: SpeechError) => void;
}

export interface SpeechSpeakSession {
  stop(): void;
}

/**
 * Pluggable local text-to-speech engine contract. Keeps speaking drills
 * independent of browser Web Speech APIs so hosts and tests can supply their
 * own local voice implementation.
 */
export interface SpeechSynthesisAdapter {
  readonly name: string;
  speak(
    request: SpeechSpeakRequest,
    listener: SpeechSpeakListener
  ): SpeechSpeakSession;
}

export interface SpeakPracticeStepInput {
  packageId: string;
  revision: number;
  itemId: string;
  answer: ContentFieldValue;
  activity: SpeakActivity;
}

export interface SpeakPracticeState {
  stepKey: string;
  packageId: string;
  revision: number;
  itemId: string;
  activityId: string;
  lang: string;
  speakableAnswer: string;
  phase: SpeakPracticePhase;
  outcome: SpeakPracticeOutcome;
  /** Monotonic generation token guarding against stale timers and speech callbacks. */
  runId: number;
  responseSeconds: number;
  remainingMs: number;
  totalWaitMs: number;
  speechRate: number;
  autoSpeakOnReveal: boolean;
  answerReady: boolean;
  interruptionReason?: string;
  speechError: SpeechError | null;
}

export interface SpeakPracticeControllerOptions {
  step: SpeakPracticeStepInput;
  speechAdapter?: SpeechSynthesisAdapter | null;
  timer?: AudioTimerScheduler;
  tickIntervalMs?: number;
  initialSpeechRate?: number;
  initialAutoSpeakOnReveal?: boolean;
  autoStartCountdown?: boolean;
  onAnswerReady?: (state: SpeakPracticeState) => void;
  onHideAnswer?: () => void;
}

export type SpeakPracticeStateListener = (state: SpeakPracticeState) => void;

export interface DailyPracticeHistoryRun {
  keys: ReadonlyArray<string>;
  attempts: ReadonlyArray<{
    rating: SelfRating;
    recordedAt: string;
  }>;
}

export interface SelectDailyPracticeOptions {
  limit?: number;
  activityKinds?: ReadonlyArray<ContentActivity['kind']>;
}

export interface DailyPracticeSelection {
  keys: string[];
  totalAvailable: number;
  counts: {
    needsReview: number;
    unseen: number;
    recalled: number;
  };
}

export function assertValidSpeechRate(rate: number): number {
  if (
    !Number.isFinite(rate) ||
    rate < SPEAK_RATE_MIN ||
    rate > SPEAK_RATE_MAX
  ) {
    throw new RangeError(
      `Speech rate must be finite and between ${SPEAK_RATE_MIN} and ${SPEAK_RATE_MAX}`
    );
  }
  return rate;
}

export function assertValidSpeakWaitSeconds(seconds: number): number {
  if (
    !Number.isFinite(seconds) ||
    seconds < SPEAK_WAIT_SECONDS_MIN ||
    seconds > SPEAK_WAIT_SECONDS_MAX
  ) {
    throw new RangeError(
      `Speak response wait must be finite and between ${SPEAK_WAIT_SECONDS_MIN} and ${SPEAK_WAIT_SECONDS_MAX} seconds`
    );
  }
  return seconds;
}

export function clampSpeakWaitSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) {
    return SPEAK_WAIT_SECONDS_MIN;
  }
  return Math.min(
    SPEAK_WAIT_SECONDS_MAX,
    Math.max(SPEAK_WAIT_SECONDS_MIN, Math.round(seconds * 10) / 10)
  );
}

function inlineNodesToSpeech(nodes: ContentInlineNode[]): string {
  return nodes
    .map(node => {
      switch (node.type) {
        case 'text':
        case 'code':
          return node.value;
        case 'strong':
        case 'emphasis':
          return inlineNodesToSpeech(node.children);
        case 'link':
          return inlineNodesToSpeech(node.label);
        case 'lineBreak':
          return ' ';
      }
    })
    .join('');
}

function blockNodesToSpeech(blocks: ContentBlockNode[]): string {
  return blocks
    .map(block => {
      switch (block.type) {
        case 'paragraph':
          return inlineNodesToSpeech(block.children);
        case 'list':
          return block.items.map(inlineNodesToSpeech).join(' ');
        case 'codeBlock':
          return block.code;
      }
    })
    .join(' ');
}

/**
 * Extracts spoken plain text from a v1/v2 content field so Markdown markers
 * (such as `**emphasis**` or link URLs) are not read aloud literally.
 */
export function extractSpeakableText(value: ContentFieldValue): string {
  const normalized = normalizeContentText(value);
  const raw =
    normalized.format === 'plain'
      ? normalized.text
      : blockNodesToSpeech(parseContentMarkdown(normalized.text));
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * Deterministically picks a short practice subset from a lesson and its local
 * rating history without introducing SRS scheduling:
 * 1) items whose latest rating was `again` then `unsure` (oldest attempt first),
 * 2) unseen items in lesson order,
 * 3) previously `recalled` items (least recently practiced first).
 */
export function selectDailyPracticeKeys(
  content: AnyContentPackage,
  runs: ReadonlyArray<DailyPracticeHistoryRun> = [],
  options: SelectDailyPracticeOptions = {}
): DailyPracticeSelection {
  const steps = buildPracticeSteps(content, {
    activityKinds: options.activityKinds,
  });
  const rawLimit = options.limit ?? DEFAULT_DAILY_SESSION_LIMIT;
  if (!Number.isInteger(rawLimit) || rawLimit < 1) {
    throw new RangeError('Daily practice limit must be a positive integer');
  }

  const latestByKey = new Map<
    string,
    { rating: SelfRating; recordedAtMs: number; order: number }
  >();
  let attemptOrder = 0;
  for (const run of runs) {
    const count = Math.min(run.keys.length, run.attempts.length);
    for (let i = 0; i < count; i++) {
      const key = run.keys[i];
      const attempt = run.attempts[i];
      const parsedMs = Date.parse(attempt.recordedAt);
      latestByKey.set(key, {
        rating: attempt.rating,
        recordedAtMs: Number.isFinite(parsedMs) ? parsedMs : 0,
        order: attemptOrder++,
      });
    }
  }

  interface RankedStep {
    key: string;
    bucket: 'needsReview' | 'unseen' | 'recalled';
    priority: number;
    recordedAtMs: number;
    attemptOrder: number;
    lessonIndex: number;
  }

  const ranked: RankedStep[] = steps.map((step, lessonIndex) => {
    const latest = latestByKey.get(step.key);
    if (!latest) {
      return {
        key: step.key,
        bucket: 'unseen',
        priority: 2,
        recordedAtMs: 0,
        attemptOrder: 0,
        lessonIndex,
      };
    }
    if (latest.rating === 'again') {
      return {
        key: step.key,
        bucket: 'needsReview',
        priority: 0,
        recordedAtMs: latest.recordedAtMs,
        attemptOrder: latest.order,
        lessonIndex,
      };
    }
    if (latest.rating === 'unsure') {
      return {
        key: step.key,
        bucket: 'needsReview',
        priority: 1,
        recordedAtMs: latest.recordedAtMs,
        attemptOrder: latest.order,
        lessonIndex,
      };
    }
    return {
      key: step.key,
      bucket: 'recalled',
      priority: 3,
      recordedAtMs: latest.recordedAtMs,
      attemptOrder: latest.order,
      lessonIndex,
    };
  });

  ranked.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    if (a.recordedAtMs !== b.recordedAtMs) {
      return a.recordedAtMs - b.recordedAtMs;
    }
    if (a.attemptOrder !== b.attemptOrder) {
      return a.attemptOrder - b.attemptOrder;
    }
    return a.lessonIndex - b.lessonIndex;
  });

  const picked = ranked.slice(0, rawLimit);
  const counts = { needsReview: 0, unseen: 0, recalled: 0 };
  for (const item of picked) {
    counts[item.bucket]++;
  }

  return {
    keys: picked.map(item => item.key),
    totalAvailable: steps.length,
    counts,
  };
}

/**
 * UI-agnostic state machine for spoken-response drills:
 * read the situation -> answer aloud within the countdown -> reveal answer and
 * listen to a local device voice -> self-rate.
 */
export class SpeakPracticeController {
  private speechAdapter: SpeechSynthesisAdapter | null;
  private readonly timer: AudioTimerScheduler;
  private readonly tickIntervalMs: number;
  private onAnswerReady?: (state: SpeakPracticeState) => void;
  private onHideAnswer?: () => void;
  private readonly listeners = new Set<SpeakPracticeStateListener>();

  private state: SpeakPracticeState;
  private activeSpeech: SpeechSpeakSession | null = null;
  private countdownTimer: unknown = null;
  private runCounter = 0;
  private disposed = false;

  constructor(options: SpeakPracticeControllerOptions) {
    this.speechAdapter = options.speechAdapter ?? null;
    this.timer = options.timer ?? defaultAudioTimerScheduler;
    this.tickIntervalMs = Math.max(
      10,
      options.tickIntervalMs ?? SPEAK_WAIT_TICK_MS
    );
    this.onAnswerReady = options.onAnswerReady;
    this.onHideAnswer = options.onHideAnswer;

    const speechRate = assertValidSpeechRate(options.initialSpeechRate ?? 1);
    const autoSpeakOnReveal = options.initialAutoSpeakOnReveal ?? true;

    this.state = this.buildStepState(options.step, {
      speechRate,
      autoSpeakOnReveal,
    });

    if (options.autoStartCountdown && this.state.responseSeconds > 0) {
      this.startCountdown();
    }
  }

  getState(): SpeakPracticeState {
    return this.state;
  }

  subscribe(listener: SpeakPracticeStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  updateHost(options: { speechAdapter?: SpeechSynthesisAdapter | null }): void {
    if (this.disposed) {
      return;
    }
    const nextAdapter = options.speechAdapter ?? null;
    if (nextAdapter === this.speechAdapter) {
      return;
    }
    if (this.state.phase === 'speaking') {
      this.stopActiveResources();
      this.commit({
        ...this.state,
        runId: this.nextRunId(),
        phase: 'answer-ready',
      });
    }
    this.speechAdapter = nextAdapter;
  }

  /**
   * Switches to another speaking item, retiring any active timer or speech
   * while preserving speech speed and auto-speak preferences.
   */
  loadStep(
    step: SpeakPracticeStepInput,
    options: { autoStart?: boolean } = {}
  ): void {
    if (this.disposed) {
      return;
    }
    this.stopActiveResources();
    const nextState = this.buildStepState(step, {
      speechRate: this.state.speechRate,
      autoSpeakOnReveal: this.state.autoSpeakOnReveal,
    });
    this.commit(nextState);
    if (options.autoStart && nextState.responseSeconds > 0) {
      this.startCountdown();
    }
  }

  startCountdown(): void {
    if (this.disposed) {
      return;
    }
    this.stopActiveResources();
    const waitMs = Math.round(this.state.responseSeconds * 1000);
    if (waitMs <= 0) {
      this.revealAnswer('manual', this.state.autoSpeakOnReveal);
      return;
    }
    this.beginCountdown(waitMs);
  }

  /**
   * Learner spoke aloud before the timer ran out and wants to check the answer
   * now. Cancels the countdown, records `in-time`, and optionally plays TTS.
   */
  finishInTime(): void {
    if (this.disposed) {
      return;
    }
    const outcome: SpeakPracticeOutcome =
      this.state.phase === 'counting-down' ? 'in-time' : 'manual';
    const shouldSpeak =
      this.state.autoSpeakOnReveal &&
      (this.state.phase === 'counting-down' ||
        this.state.responseSeconds === 0);
    this.revealAnswer(outcome, shouldSpeak);
  }

  /**
   * Synchronizes with an external card toggle (such as clicking PracticeCard's
   * "答えを見る" / "答えを閉じる" button directly).
   */
  syncAnswerRevealed(revealed: boolean): void {
    if (this.disposed) {
      return;
    }
    if (revealed && !this.state.answerReady) {
      if (this.state.phase === 'counting-down') {
        this.revealAnswer('in-time', this.state.autoSpeakOnReveal);
      } else {
        this.revealAnswer('manual', false);
      }
      return;
    }
    if (!revealed && this.state.answerReady) {
      this.stopActiveResources();
      this.commit({
        ...this.state,
        runId: this.nextRunId(),
        phase: 'ready',
        outcome: 'none',
        remainingMs: 0,
        totalWaitMs: 0,
        answerReady: false,
        interruptionReason: undefined,
        speechError: null,
      });
    }
  }

  /**
   * Hides the answer and lets the learner try saying the same sentence aloud
   * again before recording a rating.
   */
  retryAloud(): void {
    if (this.disposed) {
      return;
    }
    this.stopActiveResources();
    const reset: SpeakPracticeState = {
      ...this.state,
      runId: this.nextRunId(),
      phase: 'ready',
      outcome: 'none',
      remainingMs: 0,
      totalWaitMs: 0,
      answerReady: false,
      interruptionReason: undefined,
      speechError: null,
    };
    this.commit(reset);
    this.onHideAnswer?.();
    if (reset.responseSeconds > 0) {
      this.beginCountdown(Math.round(reset.responseSeconds * 1000));
    }
  }

  speakAnswer(): void {
    if (this.disposed || !this.state.speakableAnswer) {
      return;
    }
    this.stopActiveResources();
    const runId = this.nextRunId();
    if (!this.speechAdapter) {
      this.commit({
        ...this.state,
        runId,
        phase: 'speech-error',
        interruptionReason: undefined,
        speechError: {
          kind: 'unsupported',
          lang: this.state.lang,
          message: 'この環境では音声読み上げを利用できません',
        },
      });
      return;
    }

    this.commit({
      ...this.state,
      runId,
      phase: 'speaking',
      interruptionReason: undefined,
      speechError: null,
    });

    const request: SpeechSpeakRequest = {
      runId,
      stepKey: this.state.stepKey,
      text: this.state.speakableAnswer,
      lang: this.state.lang,
      rate: this.state.speechRate,
    };

    const listener: SpeechSpeakListener = {
      onSpeaking: eventRunId => this.handleSpeaking(eventRunId),
      onEnded: eventRunId => this.handleSpeechEnded(eventRunId),
      onInterrupted: (eventRunId, reason) =>
        this.handleSpeechInterrupted(eventRunId, reason),
      onError: (eventRunId, error) => this.handleSpeechError(eventRunId, error),
    };

    let session: SpeechSpeakSession;
    try {
      session = this.speechAdapter.speak(request, listener);
    } catch (cause) {
      this.handleSpeechError(runId, {
        kind: 'synthesis-failed',
        lang: this.state.lang,
        message: cause instanceof Error ? cause.message : String(cause),
      });
      return;
    }

    if (
      this.disposed ||
      this.state.runId !== runId ||
      this.state.phase !== 'speaking'
    ) {
      this.safeStopSpeech(session);
      return;
    }
    this.activeSpeech = session;
  }

  stop(): void {
    if (this.disposed) {
      return;
    }
    if (this.state.phase === 'counting-down') {
      this.stopActiveResources();
      this.commit({
        ...this.state,
        runId: this.nextRunId(),
        phase: 'stopped',
        remainingMs: 0,
        totalWaitMs: 0,
        interruptionReason: undefined,
      });
      return;
    }
    if (this.state.phase === 'speaking') {
      this.stopActiveResources();
      this.commit({
        ...this.state,
        runId: this.nextRunId(),
        phase: 'answer-ready',
        interruptionReason: undefined,
      });
    }
  }

  /**
   * Handles background/OS interruption. Never advances a countdown into answer
   * reveal or marks a sentence completed.
   */
  interrupt(reason: string = '外部要因により発話練習が中断されました'): void {
    if (this.disposed) {
      return;
    }
    if (
      this.state.phase !== 'counting-down' &&
      this.state.phase !== 'speaking'
    ) {
      return;
    }
    this.stopActiveResources();
    this.commit({
      ...this.state,
      runId: this.nextRunId(),
      phase: 'interrupted',
      remainingMs: 0,
      totalWaitMs: 0,
      interruptionReason: reason,
    });
  }

  setSpeechRate(rate: number): void {
    if (this.disposed) {
      return;
    }
    const validated = assertValidSpeechRate(rate);
    if (validated === this.state.speechRate) {
      return;
    }
    this.commit({
      ...this.state,
      speechRate: validated,
    });
  }

  setResponseSeconds(seconds: number): void {
    if (this.disposed) {
      return;
    }
    const validated = assertValidSpeakWaitSeconds(seconds);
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
      clampSpeakWaitSeconds(this.state.responseSeconds + deltaSeconds)
    );
  }

  setAutoSpeakOnReveal(enabled: boolean): void {
    if (this.disposed || enabled === this.state.autoSpeakOnReveal) {
      return;
    }
    this.commit({
      ...this.state,
      autoSpeakOnReveal: enabled,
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
    step: SpeakPracticeStepInput,
    preferences: { speechRate: number; autoSpeakOnReveal: boolean }
  ): SpeakPracticeState {
    const runId = this.nextRunId();
    return {
      stepKey: contentActivityKey(
        step.packageId,
        step.itemId,
        step.activity.activityId
      ),
      packageId: step.packageId,
      revision: step.revision,
      itemId: step.itemId,
      activityId: step.activity.activityId,
      lang: step.activity.lang,
      speakableAnswer: extractSpeakableText(step.answer),
      phase: 'ready',
      outcome: 'none',
      runId,
      responseSeconds: clampSpeakWaitSeconds(step.activity.responseSeconds),
      remainingMs: 0,
      totalWaitMs: 0,
      speechRate: preferences.speechRate,
      autoSpeakOnReveal: preferences.autoSpeakOnReveal,
      answerReady: false,
      interruptionReason: undefined,
      speechError: null,
    };
  }

  private beginCountdown(totalWaitMs: number): void {
    this.clearCountdownTimer();
    const waitRunId = this.nextRunId();
    const deadline = this.timer.now() + totalWaitMs;
    this.commit({
      ...this.state,
      runId: waitRunId,
      phase: 'counting-down',
      outcome: 'none',
      remainingMs: totalWaitMs,
      totalWaitMs,
      answerReady: false,
      interruptionReason: undefined,
      speechError: null,
    });

    const scheduleTick = () => {
      const remaining = Math.max(0, deadline - this.timer.now());
      const delay = Math.min(this.tickIntervalMs, remaining);
      this.countdownTimer = this.timer.setTimeout(() => {
        this.countdownTimer = null;
        if (
          this.disposed ||
          this.state.runId !== waitRunId ||
          this.state.phase !== 'counting-down'
        ) {
          return;
        }
        const nextRemaining = Math.max(0, deadline - this.timer.now());
        if (nextRemaining <= 0) {
          this.revealAnswer('timed-out', this.state.autoSpeakOnReveal);
          return;
        }
        this.commit({
          ...this.state,
          remainingMs: nextRemaining,
        });
        scheduleTick();
      }, delay);
    };

    scheduleTick();
  }

  private revealAnswer(
    outcome: SpeakPracticeOutcome,
    shouldAutoSpeak: boolean
  ): void {
    this.stopActiveResources();
    const next: SpeakPracticeState = {
      ...this.state,
      runId: this.nextRunId(),
      phase: 'answer-ready',
      outcome,
      remainingMs: 0,
      totalWaitMs: 0,
      answerReady: true,
      interruptionReason: undefined,
      speechError: null,
    };
    this.commit(next);
    this.onAnswerReady?.(next);
    if (shouldAutoSpeak && this.speechAdapter && next.speakableAnswer) {
      this.speakAnswer();
    }
  }

  private handleSpeaking(runId: number): void {
    if (this.disposed || runId !== this.state.runId) {
      return;
    }
    if (this.state.phase !== 'speaking') {
      return;
    }
    this.commit({
      ...this.state,
      speechError: null,
      interruptionReason: undefined,
    });
  }

  private handleSpeechEnded(runId: number): void {
    if (
      this.disposed ||
      runId !== this.state.runId ||
      this.state.phase !== 'speaking'
    ) {
      return;
    }
    this.activeSpeech = null;
    this.commit({
      ...this.state,
      runId: this.nextRunId(),
      phase: 'answer-ready',
    });
  }

  private handleSpeechInterrupted(runId: number, reason?: string): void {
    if (this.disposed || runId !== this.state.runId) {
      return;
    }
    this.interrupt(reason);
  }

  private handleSpeechError(runId: number, error: SpeechError): void {
    if (this.disposed || runId !== this.state.runId) {
      return;
    }
    this.stopActiveResources();
    this.commit({
      ...this.state,
      runId: this.nextRunId(),
      phase: error.kind === 'not-allowed' ? 'speech-blocked' : 'speech-error',
      interruptionReason: undefined,
      speechError: error,
    });
  }

  private nextRunId(): number {
    this.runCounter += 1;
    return this.runCounter;
  }

  private clearCountdownTimer(): void {
    if (this.countdownTimer !== null) {
      this.timer.clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
  }

  private safeStopSpeech(session: SpeechSpeakSession): void {
    try {
      session.stop();
    } catch {
      // Teardown of a retired speech session must not block state transitions.
    }
  }

  private stopActiveResources(): void {
    this.clearCountdownTimer();
    const session = this.activeSpeech;
    this.activeSpeech = null;
    if (session) {
      this.safeStopSpeech(session);
    }
  }

  private commit(next: SpeakPracticeState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}
