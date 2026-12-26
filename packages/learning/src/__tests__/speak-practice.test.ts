import { describe, expect, it, vi } from 'vitest';
import {
  ContentPackageV2Schema,
  type AnyContentPackage,
} from '@ankiniki/shared';
import type { AudioTimerScheduler } from '../audio-practice';
import {
  SPEAK_RATE_PRESETS,
  SpeakPracticeController,
  assertValidSpeakWaitSeconds,
  assertValidSpeechRate,
  extractSpeakableText,
  selectDailyPracticeKeys,
  type DailyPracticeHistoryRun,
  type SpeakPracticeStepInput,
  type SpeechSpeakListener,
  type SpeechSpeakRequest,
  type SpeechSynthesisAdapter,
} from '../speak-practice';

class FakeTimerScheduler implements AudioTimerScheduler {
  private currentMs = 0;
  private nextId = 1;
  private tasks = new Map<number, { runAt: number; callback: () => void }>();

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.tasks.set(id, { runAt: this.currentMs + Math.max(0, ms), callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number);
  }

  now(): number {
    return this.currentMs;
  }

  pendingCount(): number {
    return this.tasks.size;
  }

  advanceBy(ms: number): void {
    const target = this.currentMs + ms;
    for (;;) {
      let earliestId: number | null = null;
      let earliestRunAt = Infinity;
      for (const [id, task] of this.tasks.entries()) {
        if (task.runAt <= target && task.runAt < earliestRunAt) {
          earliestRunAt = task.runAt;
          earliestId = id;
        }
      }
      if (earliestId === null) {
        break;
      }
      const task = this.tasks.get(earliestId)!;
      this.tasks.delete(earliestId);
      this.currentMs = task.runAt;
      task.callback();
    }
    this.currentMs = target;
  }
}

interface RecordedSpeechRun {
  request: SpeechSpeakRequest;
  listener: SpeechSpeakListener;
  stopped: boolean;
}

class MockSpeechAdapter implements SpeechSynthesisAdapter {
  readonly name = 'mock-speech';
  runs: RecordedSpeechRun[] = [];
  throwOnSpeak: Error | null = null;

  speak(
    request: SpeechSpeakRequest,
    listener: SpeechSpeakListener
  ): { stop: () => void } {
    if (this.throwOnSpeak) {
      const error = this.throwOnSpeak;
      this.throwOnSpeak = null;
      throw error;
    }
    const run: RecordedSpeechRun = { request, listener, stopped: false };
    this.runs.push(run);
    return {
      stop: () => {
        run.stopped = true;
      },
    };
  }

  latest(): RecordedSpeechRun {
    const run = this.runs[this.runs.length - 1];
    if (!run) {
      throw new Error('No speech runs recorded');
    }
    return run;
  }
}

const firstSpeakStep: SpeakPracticeStepInput = {
  packageId: 'ankiniki.example.speaking',
  revision: 1,
  itemId: 'looks-good-except',
  answer: {
    format: 'markdown',
    text: 'This looks good to me, except for **one thing**.',
  },
  activity: {
    activityId: 'speak',
    kind: 'speak',
    lang: 'en-US',
    responseSeconds: 5,
  },
};

const unlimitedSpeakStep: SpeakPracticeStepInput = {
  packageId: 'ankiniki.example.speaking',
  revision: 1,
  itemId: 'no-limit-item',
  answer: {
    format: 'plain',
    text: 'Let me think about that for a second.',
  },
  activity: {
    activityId: 'speak',
    kind: 'speak',
    lang: 'en-US',
    responseSeconds: 0,
  },
};

function buildMultiSpeakLesson(count: number): AnyContentPackage {
  return ContentPackageV2Schema.parse({
    format: 'ankiniki-content',
    formatVersion: 2,
    packageId: 'ankiniki.example.daily-speaking',
    revision: 1,
    title: '毎日の発話テスト',
    visibility: 'public',
    license: 'MIT',
    items: Array.from({ length: count }, (_, index) => ({
      itemId: `sentence-${index + 1}`,
      prompt: { format: 'plain', text: `状況 ${index + 1}` },
      answer: { format: 'plain', text: `Answer sentence ${index + 1}.` },
      activities: [
        {
          activityId: 'speak',
          kind: 'speak',
          lang: 'en-US',
          responseSeconds: 5,
        },
      ],
    })),
    assets: [],
  });
}

describe('extractSpeakableText', () => {
  it('strips Markdown syntax and link URLs while preserving readable plain text', () => {
    expect(
      extractSpeakableText({
        format: 'markdown',
        text: 'This looks good to me, except for **one thing**.\n\nSee [the note](https://example.org/note) and `Let me ...`.',
      })
    ).toBe(
      'This looks good to me, except for one thing. See the note and Let me ....'
    );

    expect(
      extractSpeakableText({
        format: 'plain',
        text: '  Keep **literal** text\n  cleanly spaced.  ',
      })
    ).toBe('Keep **literal** text cleanly spaced.');
  });
});

describe('SpeakPracticeController', () => {
  it('runs countdown -> timeout reveal -> auto local TTS -> replay -> stop -> item switch', () => {
    const adapter = new MockSpeechAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();

    const controller = new SpeakPracticeController({
      step: firstSpeakStep,
      speechAdapter: adapter,
      timer,
      tickIntervalMs: 500,
      onAnswerReady,
    });

    expect(controller.getState().phase).toBe('ready');
    expect(controller.getState().speakableAnswer).toBe(
      'This looks good to me, except for one thing.'
    );

    controller.startCountdown();
    expect(controller.getState().phase).toBe('counting-down');
    expect(controller.getState().remainingMs).toBe(5000);
    expect(onAnswerReady).not.toHaveBeenCalled();

    timer.advanceBy(2000);
    expect(controller.getState().remainingMs).toBe(3000);
    expect(controller.getState().answerReady).toBe(false);

    // Reaching 0 reveals the answer with timed-out outcome and speaks via local TTS.
    timer.advanceBy(3000);
    expect(onAnswerReady).toHaveBeenCalledTimes(1);
    expect(controller.getState().answerReady).toBe(true);
    expect(controller.getState().outcome).toBe('timed-out');
    expect(controller.getState().phase).toBe('speaking');
    expect(adapter.runs).toHaveLength(1);
    expect(adapter.latest().request).toMatchObject({
      text: 'This looks good to me, except for one thing.',
      lang: 'en-US',
      rate: 1,
    });

    const firstRun = adapter.latest();
    firstRun.listener.onSpeaking?.(firstRun.request.runId);
    firstRun.listener.onEnded(firstRun.request.runId);
    expect(controller.getState().phase).toBe('answer-ready');

    // Replay at 1.25x and stop mid-speech: answer stays visible for rating.
    controller.setSpeechRate(1.25);
    controller.speakAnswer();
    expect(controller.getState().phase).toBe('speaking');
    expect(adapter.latest().request.rate).toBe(1.25);

    const secondRun = adapter.latest();
    controller.stop();
    expect(secondRun.stopped).toBe(true);
    expect(controller.getState().phase).toBe('answer-ready');
    expect(controller.getState().answerReady).toBe(true);

    // Loading a 0-second step with autoStart must NOT auto-reveal immediately.
    controller.loadStep(unlimitedSpeakStep, { autoStart: true });
    expect(controller.getState().phase).toBe('ready');
    expect(controller.getState().answerReady).toBe(false);
    expect(controller.getState().speechRate).toBe(1.25);
    expect(timer.pendingCount()).toBe(0);
  });

  it('records in-time answer before timeout, supports retryAloud, and keeps manual reveal silent', () => {
    const adapter = new MockSpeechAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();
    const onHideAnswer = vi.fn();

    const controller = new SpeakPracticeController({
      step: firstSpeakStep,
      speechAdapter: adapter,
      timer,
      onAnswerReady,
      onHideAnswer,
    });

    // Manual card reveal from ready does not start unexpected TTS.
    controller.syncAnswerRevealed(true);
    expect(controller.getState().phase).toBe('answer-ready');
    expect(controller.getState().outcome).toBe('manual');
    expect(adapter.runs).toHaveLength(0);

    // Retry aloud hides the answer and starts a fresh countdown.
    controller.retryAloud();
    expect(onHideAnswer).toHaveBeenCalledTimes(1);
    expect(controller.getState().phase).toBe('counting-down');
    expect(controller.getState().answerReady).toBe(false);

    // Finishing before countdown reaches 0 records in-time and plays TTS.
    timer.advanceBy(1500);
    controller.finishInTime();
    expect(controller.getState().outcome).toBe('in-time');
    expect(controller.getState().answerReady).toBe(true);
    expect(controller.getState().phase).toBe('speaking');
    expect(timer.pendingCount()).toBe(0);
    expect(adapter.runs).toHaveLength(1);
  });

  it('handles stop-during-countdown, interruption, TTS errors, and stale events safely', () => {
    const adapter = new MockSpeechAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();

    const controller = new SpeakPracticeController({
      step: firstSpeakStep,
      speechAdapter: adapter,
      timer,
      autoStartCountdown: true,
      onAnswerReady,
    });

    expect(controller.getState().phase).toBe('counting-down');

    // Stop during countdown must never reveal answer even after time passes.
    timer.advanceBy(1000);
    controller.stop();
    expect(controller.getState().phase).toBe('stopped');
    expect(controller.getState().answerReady).toBe(false);
    expect(timer.pendingCount()).toBe(0);
    timer.advanceBy(10000);
    expect(controller.getState().phase).toBe('stopped');
    expect(onAnswerReady).not.toHaveBeenCalled();

    // Background interruption during countdown never reveals answer.
    controller.startCountdown();
    controller.interrupt('画面がバックグラウンドに移行しました');
    expect(controller.getState().phase).toBe('interrupted');
    expect(controller.getState().answerReady).toBe(false);
    timer.advanceBy(10000);
    expect(controller.getState().phase).toBe('interrupted');
    expect(onAnswerReady).not.toHaveBeenCalled();

    // Reveal and test autoplay-blocked (not-allowed) + recovery.
    controller.finishInTime();
    controller.speakAnswer();
    const blockedRun = adapter.latest();
    blockedRun.listener.onError(blockedRun.request.runId, {
      kind: 'not-allowed',
      lang: 'en-US',
      message: 'Speech blocked until user interaction',
    });
    expect(controller.getState().phase).toBe('speech-blocked');
    expect(controller.getState().answerReady).toBe(true);

    // Retry speech, then fire stale events from blockedRun and confirm they are ignored.
    controller.speakAnswer();
    const activeRun = adapter.latest();
    blockedRun.listener.onEnded(blockedRun.request.runId);
    blockedRun.listener.onError(blockedRun.request.runId, {
      kind: 'synthesis-failed',
      lang: 'en-US',
      message: 'stale error',
    });
    expect(controller.getState().phase).toBe('speaking');

    // Interruption during speech keeps answer visible so the learner can still rate.
    activeRun.listener.onInterrupted(activeRun.request.runId, 'OS interrupted');
    expect(controller.getState().phase).toBe('interrupted');
    expect(controller.getState().answerReady).toBe(true);

    // Synchronous throw from adapter surfaces as speech-error without losing answer.
    adapter.throwOnSpeak = new Error('Voice engine crashed');
    controller.speakAnswer();
    expect(controller.getState().phase).toBe('speech-error');
    expect(controller.getState().answerReady).toBe(true);

    // Disposal suppresses late callbacks.
    const updates = vi.fn();
    controller.subscribe(updates);
    controller.dispose();
    activeRun.listener.onEnded(activeRun.request.runId);
    expect(updates).not.toHaveBeenCalled();
  });

  it('validates speech rate and response wait bounds', () => {
    expect(SPEAK_RATE_PRESETS).toEqual([0.75, 1, 1.25]);
    expect(() => assertValidSpeechRate(0.25)).toThrow(RangeError);
    expect(() => assertValidSpeechRate(3)).toThrow(RangeError);
    expect(() => assertValidSpeakWaitSeconds(-1)).toThrow(RangeError);
    expect(() => assertValidSpeakWaitSeconds(61)).toThrow(RangeError);

    const controller = new SpeakPracticeController({
      step: firstSpeakStep,
    });
    controller.stepResponseSeconds(2);
    expect(controller.getState().responseSeconds).toBe(7);
    controller.stepResponseSeconds(-20);
    expect(controller.getState().responseSeconds).toBe(0);
    controller.setAutoSpeakOnReveal(false);
    expect(controller.getState().autoSpeakOnReveal).toBe(false);
  });
});

describe('selectDailyPracticeKeys', () => {
  it('prioritizes again -> unsure -> unseen -> oldest recalled up to limit', () => {
    const lesson = buildMultiSpeakLesson(8);
    const key = (n: number) =>
      `ankiniki.example.daily-speaking/sentence-${n}/speak`;
    const runs: DailyPracticeHistoryRun[] = [
      {
        keys: [key(1), key(2), key(3), key(4), key(5)],
        attempts: [
          { rating: 'recalled', recordedAt: '2026-12-20T09:00:00Z' },
          { rating: 'unsure', recordedAt: '2026-12-21T09:00:00Z' },
          { rating: 'recalled', recordedAt: '2026-12-19T09:00:00Z' },
          { rating: 'again', recordedAt: '2026-12-22T09:00:00Z' },
          { rating: 'again', recordedAt: '2026-12-23T09:00:00Z' },
        ],
      },
      // sentence-5 was later recalled on Dec 24, so it leaves needsReview.
      {
        keys: [key(5)],
        attempts: [{ rating: 'recalled', recordedAt: '2026-12-24T09:00:00Z' }],
      },
    ];

    const five = selectDailyPracticeKeys(lesson, runs, { limit: 5 });
    expect(five.totalAvailable).toBe(8);
    expect(five.keys).toEqual([
      key(4), // again
      key(2), // unsure
      key(6), // unseen #1
      key(7), // unseen #2
      key(8), // unseen #3
    ]);
    expect(five.counts).toEqual({ needsReview: 2, unseen: 3, recalled: 0 });

    // Expanding to 7 brings in oldest recalled first (sentence-3 from Dec 19, then sentence-1 from Dec 20).
    const seven = selectDailyPracticeKeys(lesson, runs, { limit: 7 });
    expect(seven.keys).toEqual([
      key(4),
      key(2),
      key(6),
      key(7),
      key(8),
      key(3),
      key(1),
    ]);
    expect(seven.counts).toEqual({ needsReview: 2, unseen: 3, recalled: 2 });

    expect(() => selectDailyPracticeKeys(lesson, runs, { limit: 0 })).toThrow(
      RangeError
    );
  });
});
