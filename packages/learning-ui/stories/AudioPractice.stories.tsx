import { useRef, useState } from 'react';
import { Button, Text, View } from '@hozo/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import {
  createMemoryPracticeStorage,
  type AudioContentAsset,
  type AudioPlaybackAdapter,
  type AudioPlaybackListener,
  type AudioPlaybackRequest,
} from '@ankiniki/learning';
import {
  AudioPractice,
  PracticeSession,
  type AudioPracticeProps,
} from '@ankiniki/learning-ui';
import { audioDrillLesson, cueAudioUrl, lesson } from './fixtures';

interface StoryMockRun {
  request: AudioPlaybackRequest;
  listener: AudioPlaybackListener;
  stopped: boolean;
}

class StoryMockAudioAdapter implements AudioPlaybackAdapter {
  readonly name = 'storybook-mock-audio';
  runs: StoryMockRun[] = [];
  supportedTypes: Set<AudioContentAsset['mediaType']> | null = null;
  onPlayHook?: (run: StoryMockRun, index: number) => void;

  canPlayMediaType(mediaType: AudioContentAsset['mediaType']): boolean {
    if (!this.supportedTypes) {
      return true;
    }
    return this.supportedTypes.has(mediaType);
  }

  play(
    request: AudioPlaybackRequest,
    listener: AudioPlaybackListener
  ): { stop: () => void } {
    const run: StoryMockRun = { request, listener, stopped: false };
    this.runs.push(run);
    this.onPlayHook?.(run, this.runs.length);
    return {
      stop: () => {
        run.stopped = true;
      },
    };
  }

  latest(): StoryMockRun | undefined {
    return this.runs[this.runs.length - 1];
  }
}

const defaultAudioItem = audioDrillLesson.items[0];
const defaultAudioActivity = defaultAudioItem.activities[0];
if (defaultAudioActivity.kind !== 'audio-response') {
  throw new Error('Expected audio-response activity in audioDrillLesson');
}

const meta = {
  title: 'Learning/AudioPractice',
  component: AudioPractice,
  argTypes: { appearance: { control: false } },
  args: {
    content: audioDrillLesson,
    item: defaultAudioItem,
    activity: defaultAudioActivity,
  },
} satisfies Meta<typeof AudioPractice>;

export default meta;
type Story = StoryObj<typeof meta>;

const realAudioActivityKey =
  'ankiniki.example.basic-practice/english-greeting/spoken-response';

/**
 * Exercises real Chromium `<audio>` decoding and playback via `@hozo/media/audio`
 * using the checked-in self-authored `cue.wav` fixture (0.5s PCM WAV).
 */
export const RealBrowserPlayback: Story = {
  render: args => (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <Text className='text-xs'>
        実ブラウザ再生テスト（@hozo/media/audio + 同梱 cue.wav）
      </Text>
      <PracticeSession
        content={lesson}
        activityKeys={[realAudioActivityKey]}
        appearance={args.appearance}
        storage={createMemoryPracticeStorage({ profileId: 'real-audio-story' })}
        resolveAudioAsset={() => cueAudioUrl}
        interruptOnBackground={false}
      />
    </View>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    // Adjust speed to 1.5x and wait to 1s for fast real browser playback verification.
    await userEvent.click(
      canvas.getByRole('button', { name: '再生速度 1.5x' })
    );
    await expect(
      canvas.getByRole('button', { name: '再生速度 1.5x' })
    ).toHaveAttribute('aria-pressed', 'true');

    const decWait = canvas.getByRole('button', {
      name: '応答待ち時間を1秒減らす',
    });
    await userEvent.click(decWait);
    await userEvent.click(decWait);
    await expect(canvas.getByText('応答待ち：1秒')).toBeVisible();

    await userEvent.click(
      canvas.getByRole('button', { name: '問題音声を再生' })
    );

    // Wait for real audio clip to play, end, complete 1s wait, and reveal the answer.
    await waitFor(
      async () => {
        await expect(canvas.getByText(/応答待ちが完了しました/)).toBeVisible();
      },
      { timeout: 6000 }
    );
    const audioEl = canvasElement.querySelector('audio');
    await expect(audioEl).not.toBeNull();
    await expect(audioEl?.controls).toBe(false);
    await expect(audioEl?.playbackRate).toBe(1.5);
    await expect(audioEl?.ended).toBe(true);
    await expect(canvas.getByText('Good morning.')).toBeVisible();

    // Replay and immediately stop to confirm active playback can be halted cleanly.
    await userEvent.click(
      canvas.getByRole('button', { name: '問題音声をもう一度聞く' })
    );
    await userEvent.click(canvas.getByRole('button', { name: '停止' }));
    await expect(
      canvas.getByText('音声練習を停止しました（この項目は未完了です）')
    ).toBeVisible();

    // Record self-rating and complete the session.
    await userEvent.click(canvas.getByRole('button', { name: '思い出せた' }));
    await expect(
      canvas.getByRole('heading', { name: /練習完了/ })
    ).toBeVisible();
  },
};

function RealLoadFailureHarness({
  appearance,
}: Pick<AudioPracticeProps, 'appearance'>) {
  const [useValidUrl, setUseValidUrl] = useState(false);
  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <Text className='text-xs'>
        実ブラウザ読込失敗→復旧テスト（@hozo/media/audio）
      </Text>
      <View className='flex flex-row flex-wrap gap-2'>
        <Button onPress={() => setUseValidUrl(true)}>
          有効な音声パスに切り替える
        </Button>
      </View>
      <PracticeSession
        content={lesson}
        activityKeys={[realAudioActivityKey]}
        appearance={appearance}
        storage={createMemoryPracticeStorage({ profileId: 'load-error-story' })}
        resolveAudioAsset={() =>
          useValidUrl
            ? cueAudioUrl
            : 'data:audio/wav;base64,invalid-corrupted-header'
        }
        interruptOnBackground={false}
      />
    </View>
  );
}

export const RealBrowserLoadFailureRecovery: Story = {
  render: args => <RealLoadFailureHarness appearance={args.appearance} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    await userEvent.click(
      canvas.getByRole('button', { name: '応答待ち時間を0秒にする' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: '問題音声を再生' })
    );

    await waitFor(
      async () => {
        await expect(
          canvas.getByText(/音声ファイルの読み込みに失敗しました/)
        ).toBeVisible();
      },
      { timeout: 6000 }
    );
    await expect(canvas.queryByText('Good morning.')).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole('button', { name: '思い出せた' })
    ).not.toBeInTheDocument();

    await userEvent.click(
      canvas.getByRole('button', { name: '有効な音声パスに切り替える' })
    );
    await userEvent.click(canvas.getByRole('button', { name: '再生を再試行' }));

    await waitFor(
      async () => {
        await expect(canvas.getByText(/応答待ちが完了しました/)).toBeVisible();
      },
      { timeout: 6000 }
    );
    await expect(canvas.getByText('Good morning.')).toBeVisible();
  },
};

function MockedFullSessionHarness({
  appearance,
}: Pick<AudioPracticeProps, 'appearance'>) {
  const adapterRef = useRef<StoryMockAudioAdapter | null>(null);
  if (!adapterRef.current) {
    adapterRef.current = new StoryMockAudioAdapter();
  }
  const adapter = adapterRef.current;

  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <Text className='text-xs'>
        モック音声アダプタによる決定論的テスト（全フェーズ・模範音声・項目切替）
      </Text>
      <View className='flex flex-row flex-wrap gap-2'>
        <Button
          onPress={() => {
            const run = adapter.latest();
            run?.listener.onPlaying(run.request.runId);
          }}
        >
          Mock: 再生開始を通知
        </Button>
        <Button
          onPress={() => {
            const run = adapter.latest();
            run?.listener.onEnded(run.request.runId);
          }}
        >
          Mock: 再生終了を通知
        </Button>
      </View>
      <PracticeSession
        content={audioDrillLesson}
        appearance={appearance}
        storage={createMemoryPracticeStorage({ profileId: 'mock-full-story' })}
        resolveAudioAsset={asset => `/mock/${asset.path}`}
        audioAdapter={adapter}
        interruptOnBackground={false}
      />
    </View>
  );
}

export const MockedFullSessionWithModelAudio: Story = {
  render: args => <MockedFullSessionHarness appearance={args.appearance} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('問題 1 / 2')).toBeVisible();

    // Verify keyboard activation and focus on the primary play control.
    const playButton = canvas.getByRole('button', { name: '問題音声を再生' });
    playButton.focus();
    await expect(playButton).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(canvas.getByText('問題音声を読み込んでいます')).toBeVisible();

    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 再生開始を通知' })
    );
    await expect(canvas.getByText('問題音声を再生中')).toBeVisible();
    await expect(canvas.queryByText('Good morning.')).not.toBeInTheDocument();

    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 再生終了を通知' })
    );
    await expect(canvas.getByText('声に出して応答してください')).toBeVisible();

    await userEvent.click(
      canvas.getByRole('button', { name: 'すぐ答えを見る' })
    );
    await expect(canvas.getByText('Good morning.')).toBeVisible();

    // Play optional model audio after answer reveal.
    await userEvent.click(
      canvas.getByRole('button', { name: '模範音声を再生' })
    );
    await expect(canvas.getByText('模範音声を読み込んでいます')).toBeVisible();
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 再生開始を通知' })
    );
    await expect(canvas.getByText('模範音声を再生中')).toBeVisible();
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 再生終了を通知' })
    );
    await expect(canvas.getByText(/応答待ちが完了しました/)).toBeVisible();

    // Rate item 1 -> advances cleanly to item 2 with fresh audio state.
    await userEvent.click(canvas.getByRole('button', { name: '思い出せた' }));
    await expect(canvas.getByText('問題 2 / 2')).toBeVisible();
    await expect(canvas.queryByText('Good evening.')).not.toBeInTheDocument();
    await expect(
      canvas.getByRole('button', { name: '問題音声を再生' })
    ).toBeVisible();

    // Complete item 2 via 0s wait.
    await userEvent.click(
      canvas.getByRole('button', { name: '応答待ち時間を0秒にする' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: '問題音声を再生' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 再生開始を通知' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 再生終了を通知' })
    );
    await expect(canvas.getByText('Good evening.')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'あいまい' }));
    await expect(
      canvas.getByRole('heading', { name: /練習完了/ })
    ).toBeVisible();
  },
};

function MockedAutoplayHarness({
  appearance,
}: Pick<AudioPracticeProps, 'appearance'>) {
  const adapterRef = useRef<StoryMockAudioAdapter | null>(null);
  if (!adapterRef.current) {
    const mock = new StoryMockAudioAdapter();
    mock.onPlayHook = (run, attempt) => {
      if (attempt === 1) {
        run.listener.onError(run.request.runId, {
          kind: 'autoplay-blocked',
          clipRole: run.request.clipRole,
          assetId: run.request.asset.assetId,
          src: run.request.src,
          message: 'NotAllowedError: browser blocked playback',
        });
        return;
      }
      run.listener.onPlaying(run.request.runId);
      run.listener.onEnded(run.request.runId);
    };
    adapterRef.current = mock;
  }

  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <Text className='text-xs'>
        モック音声アダプタによる自動再生拒否と手動再試行のテスト
      </Text>
      <PracticeSession
        content={audioDrillLesson}
        activityKeys={[
          'ankiniki.example.audio-drill/morning-greeting/spoken-response',
        ]}
        appearance={appearance}
        storage={createMemoryPracticeStorage({ profileId: 'autoplay-story' })}
        resolveAudioAsset={asset => `/mock/${asset.path}`}
        audioAdapter={adapterRef.current}
        interruptOnBackground={false}
      />
    </View>
  );
}

export const MockedAutoplayBlockedAndRecovery: Story = {
  render: args => <MockedAutoplayHarness appearance={args.appearance} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole('button', { name: '応答待ち時間を0秒にする' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: '問題音声を再生' })
    );
    await expect(
      canvas.getByText('ブラウザの自動再生制限により再生できませんでした')
    ).toBeVisible();
    await expect(canvas.queryByText('Good morning.')).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole('button', { name: '思い出せた' })
    ).not.toBeInTheDocument();

    await userEvent.click(canvas.getByRole('button', { name: '再生を再試行' }));
    await expect(canvas.getByText(/応答待ちが完了しました/)).toBeVisible();
    await expect(canvas.getByText('Good morning.')).toBeVisible();
  },
};

function MockedInterruptionHarness({
  appearance,
}: Pick<AudioPracticeProps, 'appearance'>) {
  const adapterRef = useRef<StoryMockAudioAdapter | null>(null);
  if (!adapterRef.current) {
    adapterRef.current = new StoryMockAudioAdapter();
  }
  const adapter = adapterRef.current;

  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <Text className='text-xs'>
        モック音声アダプタによる OS 中断・古いイベント遮断テスト
      </Text>
      <View className='flex flex-row flex-wrap gap-2'>
        <Button
          onPress={() => {
            const run = adapter.latest();
            run?.listener.onPlaying(run.request.runId);
          }}
        >
          Mock: 再生開始
        </Button>
        <Button
          onPress={() => {
            const run = adapter.latest();
            run?.listener.onInterrupted(
              run.request.runId,
              '着信により中断しました'
            );
          }}
        >
          Mock: OS 中断を発生
        </Button>
        <Button
          onPress={() => {
            const stale = adapter.runs[0];
            stale?.listener.onEnded(stale.request.runId);
          }}
        >
          Mock: 初回 run の古い終了イベントを送信
        </Button>
      </View>
      <PracticeSession
        content={audioDrillLesson}
        activityKeys={[
          'ankiniki.example.audio-drill/morning-greeting/spoken-response',
        ]}
        appearance={appearance}
        storage={createMemoryPracticeStorage({ profileId: 'interrupt-story' })}
        resolveAudioAsset={asset => `/mock/${asset.path}`}
        audioAdapter={adapter}
        interruptOnBackground={false}
      />
    </View>
  );
}

export const MockedInterruptionAndStaleEvents: Story = {
  render: args => <MockedInterruptionHarness appearance={args.appearance} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole('button', { name: '問題音声を再生' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 再生開始' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: OS 中断を発生' })
    );

    await expect(
      canvas.getByText(
        '音声練習が中断されました（完了・回答として記録していません）'
      )
    ).toBeVisible();
    await expect(canvas.getByText('着信により中断しました')).toBeVisible();
    await expect(canvas.queryByText('Good morning.')).not.toBeInTheDocument();

    // Retry starts run #2; firing stale onEnded from run #1 must not advance run #2.
    await userEvent.click(
      canvas.getByRole('button', { name: '最初からやり直す' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 再生開始' })
    );
    await userEvent.click(
      canvas.getByRole('button', {
        name: 'Mock: 初回 run の古い終了イベントを送信',
      })
    );
    await expect(canvas.getByText('問題音声を再生中')).toBeVisible();
    await expect(canvas.queryByText('Good morning.')).not.toBeInTheDocument();
  },
};

function MockedAudioFirstAndStopHarness({
  appearance,
}: Pick<AudioPracticeProps, 'appearance'>) {
  const adapterRef = useRef<StoryMockAudioAdapter | null>(null);
  if (!adapterRef.current) {
    const mock = new StoryMockAudioAdapter();
    mock.onPlayHook = run => {
      run.listener.onPlaying(run.request.runId);
      run.listener.onEnded(run.request.runId);
    };
    adapterRef.current = mock;
  }

  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <Text className='text-xs'>
        モック音声アダプタによる音声先行モード・応答待ち中の停止テスト
      </Text>
      <PracticeSession
        content={audioDrillLesson}
        appearance={appearance}
        defaultAudioFirst
        storage={createMemoryPracticeStorage({
          profileId: 'audio-first-story',
        })}
        resolveAudioAsset={asset => `/mock/${asset.path}`}
        audioAdapter={adapterRef.current}
        interruptOnBackground={false}
      />
    </View>
  );
}

export const MockedStopDuringWaitAndAudioFirst: Story = {
  render: args => (
    <MockedAudioFirstAndStopHarness appearance={args.appearance} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    // Prompt text is hidden in audio-first mode until toggled or answer is revealed.
    await expect(
      canvas.getByText(
        '音声先行モードです。問題音声を聞いて声に出して応答してください。'
      )
    ).toBeVisible();
    await expect(
      canvas.queryByText(/朝の挨拶を英語で声に出してください/)
    ).not.toBeInTheDocument();

    await userEvent.click(canvas.getByRole('button', { name: '問題文を表示' }));
    await expect(
      canvas.getByText(/朝の挨拶を英語で声に出してください/)
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: '問題文を隠す' }));
    await expect(
      canvas.queryByText(/朝の挨拶を英語で声に出してください/)
    ).not.toBeInTheDocument();

    // Enter waiting-response and stop mid-wait -> must NOT reveal answer.
    await userEvent.click(
      canvas.getByRole('button', { name: '問題音声を再生' })
    );
    await expect(canvas.getByText('声に出して応答してください')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: '停止' }));
    await expect(
      canvas.getByText('音声練習を停止しました（この項目は未完了です）')
    ).toBeVisible();
    await expect(canvas.queryByText('Good morning.')).not.toBeInTheDocument();

    // Manually reveal answer -> prompt & answer visible -> advance to item 2 -> prompt hidden again.
    await userEvent.click(canvas.getByRole('button', { name: '答えを見る' }));
    await expect(
      canvas.getByText(/朝の挨拶を英語で声に出してください/)
    ).toBeVisible();
    await expect(canvas.getByText('Good morning.')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: '思い出せた' }));

    await expect(canvas.getByText('問題 2 / 2')).toBeVisible();
    await expect(
      canvas.queryByText(/夜の挨拶を英語で声に出してください/)
    ).not.toBeInTheDocument();
  },
};

export const MockedMissingAndUnsupportedAudio: Story = {
  render: args => {
    const unsupportedAdapter = new StoryMockAudioAdapter();
    unsupportedAdapter.supportedTypes = new Set(['audio/mpeg']);
    const item = audioDrillLesson.items[0];
    const activity = item.activities[0];
    if (activity.kind !== 'audio-response') {
      throw new Error('Expected audio-response activity');
    }

    return (
      <View className='flex w-full min-w-0 max-w-2xl flex-col gap-6'>
        <AudioPractice
          content={audioDrillLesson}
          item={item}
          activity={activity}
          resolveAssetSrc={() => null}
          audioAdapter={new StoryMockAudioAdapter()}
          appearance={args.appearance}
          interruptOnBackground={false}
        />
        <AudioPractice
          content={audioDrillLesson}
          item={item}
          activity={activity}
          resolveAssetSrc={asset => `/mock/${asset.path}`}
          audioAdapter={unsupportedAdapter}
          appearance={args.appearance}
          interruptOnBackground={false}
        />
      </View>
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText('音声ファイルが見つからないため開始できません')
    ).toBeVisible();
    await expect(
      canvas.getByText('この環境では未対応の音声形式です')
    ).toBeVisible();
    const retryButtons = canvas.getAllByRole('button', {
      name: '再生を再試行',
    });
    expect(retryButtons).toHaveLength(2);
    await expect(retryButtons[0]).toBeDisabled();
    await expect(retryButtons[1]).toBeDisabled();
  },
};

export const DarkAndNarrowAudioPractice: Story = {
  globals: { theme: 'dark' },
  decorators: [
    Story => (
      <div style={{ width: 280, maxWidth: '100%', minWidth: 0 }}>
        <Story />
      </div>
    ),
  ],
  render: args => (
    <PracticeSession
      content={audioDrillLesson}
      activityKeys={[
        'ankiniki.example.audio-drill/morning-greeting/spoken-response',
      ]}
      appearance={args.appearance}
      storage={createMemoryPracticeStorage({ profileId: 'narrow-audio-story' })}
      resolveAudioAsset={asset => `/mock/${asset.path}`}
      audioAdapter={new StoryMockAudioAdapter()}
      interruptOnBackground={false}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const card = canvas.getByRole('group', { name: audioDrillLesson.title });
    await expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
    await expect(getComputedStyle(card).backgroundColor).toBe(
      'rgb(30, 43, 36)'
    );
  },
};
