import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_PLAYBACK_RATE_PRESETS,
  AudioPracticeController,
  assertValidPlaybackRate,
  assertValidResponseSeconds,
  createBaseUrlAudioAssetResolver,
  type AudioContentAsset,
  type AudioPlaybackAdapter,
  type AudioPlaybackListener,
  type AudioPlaybackRequest,
  type AudioPracticeStepInput,
  type AudioTimerScheduler,
} from '../audio-practice';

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

interface RecordedRun {
  request: AudioPlaybackRequest;
  listener: AudioPlaybackListener;
  stopped: boolean;
  appliedRates: number[];
}

class MockAudioAdapter implements AudioPlaybackAdapter {
  readonly name = 'mock-audio';
  runs: RecordedRun[] = [];
  supportedTypes: Set<AudioContentAsset['mediaType']> | null = null;
  playThrowError: Error | null = null;
  rateThrowError: Error | null = null;

  canPlayMediaType(mediaType: AudioContentAsset['mediaType']): boolean {
    if (!this.supportedTypes) {
      return true;
    }
    return this.supportedTypes.has(mediaType);
  }

  play(
    request: AudioPlaybackRequest,
    listener: AudioPlaybackListener
  ): { stop: () => void; setPlaybackRate: (rate: number) => void } {
    if (this.playThrowError) {
      const error = this.playThrowError;
      this.playThrowError = null;
      throw error;
    }
    const record: RecordedRun = {
      request,
      listener,
      stopped: false,
      appliedRates: [],
    };
    this.runs.push(record);
    return {
      stop: () => {
        record.stopped = true;
      },
      setPlaybackRate: (rate: number) => {
        if (this.rateThrowError) {
          const error = this.rateThrowError;
          this.rateThrowError = null;
          throw error;
        }
        record.appliedRates.push(rate);
      },
    };
  }

  latest(): RecordedRun {
    const run = this.runs[this.runs.length - 1];
    if (!run) {
      throw new Error('No playback runs recorded');
    }
    return run;
  }
}

const promptAsset: AudioContentAsset = {
  assetId: 'prompt-cue',
  kind: 'audio',
  path: 'audio/cue.wav',
  mediaType: 'audio/wav',
  byteLength: 16044,
  sha256: 'a'.repeat(64),
  visibility: 'public',
  license: 'MIT',
};

const modelAsset: AudioContentAsset = {
  assetId: 'model-answer',
  kind: 'audio',
  path: 'audio/model.ogg',
  mediaType: 'audio/ogg',
  byteLength: 20480,
  sha256: 'b'.repeat(64),
  visibility: 'public',
  license: 'MIT',
};

const stepWithModelAudio: AudioPracticeStepInput = {
  packageId: 'ankiniki.example.audio-drill',
  revision: 1,
  itemId: 'greeting-1',
  activity: {
    activityId: 'spoken-response',
    kind: 'audio-response',
    promptAudioId: 'prompt-cue',
    answerAudioId: 'model-answer',
    responseSeconds: 3,
  },
  assets: [promptAsset, modelAsset],
};

const secondStep: AudioPracticeStepInput = {
  packageId: 'ankiniki.example.audio-drill',
  revision: 1,
  itemId: 'greeting-2',
  activity: {
    activityId: 'spoken-response',
    kind: 'audio-response',
    promptAudioId: 'prompt-cue',
    responseSeconds: 0,
  },
  assets: [promptAsset],
};

describe('AudioPracticeController', () => {
  it('runs idle -> loading -> playing-prompt -> waiting-response -> answer-ready -> playing-model -> answer-ready', () => {
    const adapter = new MockAudioAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();

    const controller = new AudioPracticeController({
      step: stepWithModelAudio,
      adapter,
      resolveAssetSrc: createBaseUrlAudioAssetResolver('/media'),
      timer,
      tickIntervalMs: 500,
      onAnswerReady,
    });

    expect(controller.getState().phase).toBe('idle');
    expect(controller.getState().canPlayPrompt).toBe(true);
    expect(controller.getState().canPlayModel).toBe(true);
    expect(controller.getState().answerReady).toBe(false);

    controller.startPrompt();
    expect(controller.getState().phase).toBe('loading');
    expect(adapter.latest().request.src).toBe('/media/audio/cue.wav');
    expect(adapter.latest().request.playbackRate).toBe(1);

    // An ended event before observed playback start must not advance the drill.
    const promptRun = adapter.latest();
    promptRun.listener.onEnded(promptRun.request.runId);
    expect(controller.getState().phase).toBe('loading');

    // Observed playback start -> playing-prompt.
    promptRun.listener.onPlaying(promptRun.request.runId);
    expect(controller.getState().phase).toBe('playing-prompt');
    expect(controller.getState().answerReady).toBe(false);

    // Observed end -> waiting-response for 3000ms.
    promptRun.listener.onEnded(promptRun.request.runId);
    expect(controller.getState().phase).toBe('waiting-response');
    expect(controller.getState().remainingWaitMs).toBe(3000);
    expect(onAnswerReady).not.toHaveBeenCalled();

    // Duplicate onEnded from the already-ended run must not reset the wait timer.
    timer.advanceBy(1000);
    expect(controller.getState().remainingWaitMs).toBe(2000);
    promptRun.listener.onEnded(promptRun.request.runId);
    expect(controller.getState().remainingWaitMs).toBe(2000);

    // Complete remaining wait -> answer-ready.
    timer.advanceBy(2000);
    expect(controller.getState().phase).toBe('answer-ready');
    expect(controller.getState().answerReady).toBe(true);
    expect(controller.getState().remainingWaitMs).toBe(0);
    expect(onAnswerReady).toHaveBeenCalledTimes(1);

    // Optional model audio playback -> playing-model -> answer-ready.
    controller.playModelAudio();
    expect(controller.getState().phase).toBe('loading');
    expect(controller.getState().activeClipRole).toBe('answer');
    const modelRun = adapter.latest();
    expect(modelRun.request.src).toBe('/media/audio/model.ogg');
    modelRun.listener.onPlaying(modelRun.request.runId);
    expect(controller.getState().phase).toBe('playing-model');
    modelRun.listener.onEnded(modelRun.request.runId);
    expect(controller.getState().phase).toBe('answer-ready');
    expect(controller.getState().answerReady).toBe(true);
    expect(onAnswerReady).toHaveBeenCalledTimes(1);
  });

  it('transitions directly to answer-ready when responseSeconds is 0', () => {
    const adapter = new MockAudioAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();

    const controller = new AudioPracticeController({
      step: secondStep,
      adapter,
      resolveAssetSrc: asset => `/${asset.path}`,
      timer,
      onAnswerReady,
    });

    controller.startPrompt();
    const run = adapter.latest();
    run.listener.onPlaying(run.request.runId);
    run.listener.onEnded(run.request.runId);

    expect(controller.getState().phase).toBe('answer-ready');
    expect(controller.getState().answerReady).toBe(true);
    expect(timer.pendingCount()).toBe(0);
    expect(onAnswerReady).toHaveBeenCalledTimes(1);
  });

  it('handles autoplay rejection without marking completed and recovers on retry', () => {
    const adapter = new MockAudioAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();

    const controller = new AudioPracticeController({
      step: stepWithModelAudio,
      adapter,
      resolveAssetSrc: asset => `/${asset.path}`,
      timer,
      onAnswerReady,
    });

    controller.startPrompt();
    const firstRun = adapter.latest();
    firstRun.listener.onError(firstRun.request.runId, {
      kind: 'autoplay-blocked',
      clipRole: 'prompt',
      assetId: 'prompt-cue',
      src: '/audio/cue.wav',
      message: 'NotAllowedError: play() failed because user did not interact',
    });

    expect(controller.getState().phase).toBe('autoplay-blocked');
    expect(controller.getState().answerReady).toBe(false);
    expect(controller.getState().error?.kind).toBe('autoplay-blocked');
    expect(onAnswerReady).not.toHaveBeenCalled();

    // Retry starts a new run and recovers cleanly.
    controller.retry();
    expect(controller.getState().phase).toBe('loading');
    const retryRun = adapter.latest();
    expect(retryRun.request.runId).toBeGreaterThan(firstRun.request.runId);
    retryRun.listener.onPlaying(retryRun.request.runId);
    expect(controller.getState().phase).toBe('playing-prompt');
    expect(controller.getState().error).toBeNull();

    // Synchronous NotAllowedError thrown from adapter.play is also classified.
    adapter.playThrowError = Object.assign(
      new Error('Browser blocked audio playback'),
      { name: 'NotAllowedError' }
    );
    controller.repeatPrompt();
    expect(controller.getState().phase).toBe('autoplay-blocked');
    expect(controller.getState().answerReady).toBe(false);
  });

  it('handles load failure, stop during wait, and OS interruption without advancing or completing', () => {
    const adapter = new MockAudioAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();

    const controller = new AudioPracticeController({
      step: stepWithModelAudio,
      adapter,
      resolveAssetSrc: asset => `/${asset.path}`,
      timer,
      onAnswerReady,
    });

    // 1. Load failure
    controller.startPrompt();
    const failedRun = adapter.latest();
    failedRun.listener.onError(failedRun.request.runId, {
      kind: 'load-failed',
      clipRole: 'prompt',
      assetId: 'prompt-cue',
      message: 'Audio file failed to decode',
    });
    expect(controller.getState().phase).toBe('error');
    expect(controller.getState().answerReady).toBe(false);
    expect(onAnswerReady).not.toHaveBeenCalled();

    // 2. Stop during response wait cancels timer and never reveals answer
    controller.retry();
    const waitRun = adapter.latest();
    waitRun.listener.onPlaying(waitRun.request.runId);
    waitRun.listener.onEnded(waitRun.request.runId);
    expect(controller.getState().phase).toBe('waiting-response');
    expect(timer.pendingCount()).toBe(1);

    timer.advanceBy(1000);
    controller.stop();
    expect(controller.getState().phase).toBe('stopped');
    expect(controller.getState().answerReady).toBe(false);
    expect(timer.pendingCount()).toBe(0);

    timer.advanceBy(10000);
    expect(controller.getState().phase).toBe('stopped');
    expect(controller.getState().answerReady).toBe(false);
    expect(onAnswerReady).not.toHaveBeenCalled();

    // 3. OS interruption during playing-prompt
    controller.startPrompt();
    const interruptedPlay = adapter.latest();
    interruptedPlay.listener.onPlaying(interruptedPlay.request.runId);
    interruptedPlay.listener.onInterrupted(
      interruptedPlay.request.runId,
      'OS audio session interrupted'
    );
    expect(controller.getState().phase).toBe('interrupted');
    expect(controller.getState().interruptionReason).toBe(
      'OS audio session interrupted'
    );
    expect(interruptedPlay.stopped).toBe(true);
    expect(controller.getState().answerReady).toBe(false);
    expect(onAnswerReady).not.toHaveBeenCalled();

    // 4. OS interruption during waiting-response cancels timer and never advances
    controller.retry();
    const interruptedWait = adapter.latest();
    interruptedWait.listener.onPlaying(interruptedWait.request.runId);
    interruptedWait.listener.onEnded(interruptedWait.request.runId);
    expect(controller.getState().phase).toBe('waiting-response');

    controller.interrupt('アプリがバックグラウンドに移行しました');
    expect(controller.getState().phase).toBe('interrupted');
    expect(timer.pendingCount()).toBe(0);
    timer.advanceBy(5000);
    expect(controller.getState().phase).toBe('interrupted');
    expect(controller.getState().answerReady).toBe(false);
    expect(onAnswerReady).not.toHaveBeenCalled();
  });

  it('ignores stale player events and stale timers across retry and item switching', () => {
    const adapter = new MockAudioAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();

    const controller = new AudioPracticeController({
      step: stepWithModelAudio,
      adapter,
      resolveAssetSrc: asset => `/${asset.path}`,
      timer,
      onAnswerReady,
    });

    // Start first run, then repeat before first run ends.
    controller.startPrompt();
    const firstRun = adapter.latest();
    firstRun.listener.onPlaying(firstRun.request.runId);

    controller.repeatPrompt();
    expect(firstRun.stopped).toBe(true);
    const secondRun = adapter.latest();
    expect(controller.getState().phase).toBe('loading');

    // Late events from firstRun must have zero effect on secondRun.
    firstRun.listener.onEnded(firstRun.request.runId);
    firstRun.listener.onError(firstRun.request.runId, {
      kind: 'load-failed',
      clipRole: 'prompt',
      message: 'stale error',
    });
    firstRun.listener.onInterrupted(firstRun.request.runId, 'stale interrupt');
    expect(controller.getState().phase).toBe('loading');
    expect(controller.getState().error).toBeNull();

    // Let secondRun enter waiting-response, then switch to secondStep.
    secondRun.listener.onPlaying(secondRun.request.runId);
    secondRun.listener.onEnded(secondRun.request.runId);
    expect(controller.getState().phase).toBe('waiting-response');

    controller.setPlaybackRate(1.25);
    controller.setAudioFirst(true);
    controller.setPromptTextRevealed(true);

    controller.loadStep(secondStep);
    expect(controller.getState().itemId).toBe('greeting-2');
    expect(controller.getState().phase).toBe('idle');
    expect(controller.getState().answerReady).toBe(false);
    expect(controller.getState().responseSeconds).toBe(0);
    // Session preferences persist across items, while per-step prompt reveal resets.
    expect(controller.getState().playbackRate).toBe(1.25);
    expect(controller.getState().audioFirst).toBe(true);
    expect(controller.getState().promptTextRevealed).toBe(false);
    expect(timer.pendingCount()).toBe(0);

    // Late events from previous item and elapsed time cannot advance the new item.
    secondRun.listener.onPlaying(secondRun.request.runId);
    secondRun.listener.onEnded(secondRun.request.runId);
    timer.advanceBy(10000);
    expect(controller.getState().phase).toBe('idle');
    expect(controller.getState().answerReady).toBe(false);
    expect(onAnswerReady).not.toHaveBeenCalled();
  });

  it('detects missing assets and unsupported formats before playback starts', () => {
    const adapter = new MockAudioAdapter();
    adapter.supportedTypes = new Set(['audio/mpeg']);

    const unsupportedController = new AudioPracticeController({
      step: stepWithModelAudio,
      adapter,
      resolveAssetSrc: asset => `/${asset.path}`,
    });
    expect(unsupportedController.getState().phase).toBe('error');
    expect(unsupportedController.getState().canPlayPrompt).toBe(false);
    expect(unsupportedController.getState().error?.kind).toBe(
      'unsupported-format'
    );
    unsupportedController.startPrompt();
    expect(adapter.runs).toHaveLength(0);

    const missingController = new AudioPracticeController({
      step: stepWithModelAudio,
      adapter: new MockAudioAdapter(),
      resolveAssetSrc: () => null,
    });
    expect(missingController.getState().phase).toBe('error');
    expect(missingController.getState().error?.kind).toBe('missing-asset');
    expect(missingController.getState().modelAudioError?.kind).toBe(
      'missing-asset'
    );

    // Providing a working resolver via updateHost recovers pre-flight error.
    missingController.updateHost({
      resolveAssetSrc: asset => `https://cdn.example.org/${asset.path}`,
    });
    expect(missingController.getState().phase).toBe('idle');
    expect(missingController.getState().canPlayPrompt).toBe(true);
    expect(missingController.getState().canPlayModel).toBe(true);
    expect(missingController.getState().error).toBeNull();
  });

  it('supports adjustable playback speed, wait time, skip-to-answer, and disposal', () => {
    expect(AUDIO_PLAYBACK_RATE_PRESETS).toEqual([0.75, 1, 1.25, 1.5]);
    expect(() => assertValidPlaybackRate(0)).toThrow(RangeError);
    expect(() => assertValidPlaybackRate(2.5)).toThrow(RangeError);
    expect(() => assertValidResponseSeconds(-1)).toThrow(RangeError);
    expect(() => assertValidResponseSeconds(61)).toThrow(RangeError);

    const adapter = new MockAudioAdapter();
    const timer = new FakeTimerScheduler();
    const onAnswerReady = vi.fn();

    const controller = new AudioPracticeController({
      step: stepWithModelAudio,
      adapter,
      resolveAssetSrc: asset => `/${asset.path}`,
      timer,
      onAnswerReady,
    });

    controller.stepResponseSeconds(2);
    expect(controller.getState().responseSeconds).toBe(5);
    controller.stepResponseSeconds(-10);
    expect(controller.getState().responseSeconds).toBe(0);
    controller.setResponseSeconds(4);

    controller.startPrompt();
    const run = adapter.latest();
    run.listener.onPlaying(run.request.runId);
    controller.setPlaybackRate(1.5);
    expect(run.appliedRates).toEqual([1.5]);

    // Rate rejection surfaces as rate-rejected without advancing.
    adapter.rateThrowError = new Error('Engine rejected playback rate');
    controller.setPlaybackRate(0.75);
    expect(controller.getState().phase).toBe('error');
    expect(controller.getState().error?.kind).toBe('rate-rejected');
    expect(controller.getState().answerReady).toBe(false);

    // Recover and skip remaining response wait explicitly.
    controller.retry();
    const nextRun = adapter.latest();
    nextRun.listener.onPlaying(nextRun.request.runId);
    nextRun.listener.onEnded(nextRun.request.runId);
    expect(controller.getState().phase).toBe('waiting-response');

    controller.skipWaitToAnswer();
    expect(controller.getState().phase).toBe('answer-ready');
    expect(controller.getState().answerReady).toBe(true);
    expect(timer.pendingCount()).toBe(0);
    expect(onAnswerReady).toHaveBeenCalledTimes(1);

    // Disposal stops active playback and prevents further listener updates.
    controller.playModelAudio();
    const modelRun = adapter.latest();
    const updates = vi.fn();
    controller.subscribe(updates);
    controller.dispose();
    expect(modelRun.stopped).toBe(true);
    modelRun.listener.onPlaying(modelRun.request.runId);
    modelRun.listener.onEnded(modelRun.request.runId);
    expect(updates).not.toHaveBeenCalled();
  });
});
