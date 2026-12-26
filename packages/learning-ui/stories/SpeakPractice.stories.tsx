import { useRef, useState } from 'react';
import { Button, Text, View } from '@hozo/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import {
  createMemoryPracticeStorage,
  type AudioTimerScheduler,
  type SpeechSpeakListener,
  type SpeechSpeakRequest,
  type SpeechSynthesisAdapter,
} from '@ankiniki/learning';
import {
  PracticeSession,
  SpeakPractice,
  type SpeakPracticeProps,
} from '@ankiniki/learning-ui';
import { speakingLesson } from './fixtures';

class StoryTimerScheduler implements AudioTimerScheduler {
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

interface StorySpeechRun {
  request: SpeechSpeakRequest;
  listener: SpeechSpeakListener;
  stopped: boolean;
}

class StoryMockSpeechAdapter implements SpeechSynthesisAdapter {
  readonly name = 'storybook-mock-speech';
  runs: StorySpeechRun[] = [];
  onSpeakHook?: (run: StorySpeechRun, attempt: number) => void;

  speak(
    request: SpeechSpeakRequest,
    listener: SpeechSpeakListener
  ): { stop: () => void } {
    const run: StorySpeechRun = { request, listener, stopped: false };
    this.runs.push(run);
    this.onSpeakHook?.(run, this.runs.length);
    return {
      stop: () => {
        run.stopped = true;
      },
    };
  }

  latest(): StorySpeechRun | undefined {
    return this.runs[this.runs.length - 1];
  }
}

const defaultSpeakItem = speakingLesson.items[0];
const defaultSpeakActivity = defaultSpeakItem.activities[0];
if (defaultSpeakActivity.kind !== 'speak') {
  throw new Error('Expected speak activity in speakingLesson');
}

const meta = {
  title: 'Learning/SpeakPractice',
  component: SpeakPractice,
  argTypes: { appearance: { control: false } },
  args: {
    content: speakingLesson,
    item: defaultSpeakItem,
    activity: defaultSpeakActivity,
  },
} satisfies Meta<typeof SpeakPractice>;

export default meta;
type Story = StoryObj<typeof meta>;

function DailyTimedSessionHarness({
  appearance,
}: Pick<SpeakPracticeProps, 'appearance'>) {
  const timerRef = useRef<StoryTimerScheduler | null>(null);
  if (!timerRef.current) {
    timerRef.current = new StoryTimerScheduler();
  }
  const adapterRef = useRef<StoryMockSpeechAdapter | null>(null);
  if (!adapterRef.current) {
    adapterRef.current = new StoryMockSpeechAdapter();
  }
  const [spokenLog, setSpokenLog] = useState<string[]>([]);
  const timer = timerRef.current;
  const adapter = adapterRef.current;

  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <Text className='text-xs'>
        モック読み上げ＋仮想タイマーによる日次発話セッション検証
      </Text>
      <View className='flex flex-row flex-wrap gap-2'>
        <Button
          onPress={() => {
            timer.advanceBy(5000);
            const run = adapter.latest();
            if (run) {
              setSpokenLog(prev => [
                ...prev,
                `${run.request.lang}@${run.request.rate}:${run.request.text}`,
              ]);
            }
          }}
        >
          Mock: 5秒経過
        </Button>
        <Button
          onPress={() => {
            const run = adapter.latest();
            run?.listener.onEnded(run.request.runId);
          }}
        >
          Mock: 読み上げ完了
        </Button>
      </View>
      <Text className='text-xs'>読み上げ履歴：{spokenLog.join(' / ')}</Text>
      <PracticeSession
        content={speakingLesson}
        activityKeys={[
          'ankiniki.example.speaking/looks-good-except/speak',
          'ankiniki.example.speaking/ran-into-a-problem/speak',
        ]}
        appearance={appearance}
        storage={createMemoryPracticeStorage({ profileId: 'daily-speak' })}
        speechAdapter={adapter}
        speakTimer={timer}
        autoStartSpeak
        interruptOnBackground={false}
      />
    </View>
  );
}

export const DailySpeakingCountdownAndAutoSpeak: Story = {
  render: args => <DailyTimedSessionHarness appearance={args.appearance} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('問題 1 / 2')).toBeVisible();
    await expect(
      canvas.getByText('制限時間内に声に出して答えてください')
    ).toBeVisible();
    await expect(canvas.getByText('残り時間：5秒（目安：5秒）')).toBeVisible();

    // Timeout reveals Markdown answer and reads stripped plain text aloud.
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 5秒経過' })
    );
    await expect(
      canvas.getByText('端末の音声で答えを読み上げ中（en-US）')
    ).toBeVisible();
    await expect(
      canvas.getByText(/en-US@1:This looks good to me, except for one thing\./)
    ).toBeVisible();
    await expect(canvas.getByText('one thing')).toBeVisible();

    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 読み上げ完了' })
    );
    await expect(
      canvas.getByText(
        '時間になりました。答えと音声を確認して自己評価してください'
      )
    ).toBeVisible();

    // Rate item 1 -> item 2 auto-starts its countdown immediately.
    await userEvent.click(canvas.getByRole('button', { name: '思い出せた' }));
    await expect(canvas.getByText('問題 2 / 2')).toBeVisible();
    await expect(
      canvas.getByText('制限時間内に声に出して答えてください')
    ).toBeVisible();

    // Finish item 2 early in time and complete the session.
    await userEvent.click(
      canvas.getByRole('button', { name: '言えた・答えを見る' })
    );
    await expect(
      canvas.getByText('I ran into an unexpected problem.')
    ).toBeVisible();
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 読み上げ完了' })
    );
    await expect(
      canvas.getByText(
        '時間内に応答できました。答えと音声を確認して自己評価してください'
      )
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'あいまい' }));
    await expect(
      canvas.getByRole('heading', { name: /練習完了/ })
    ).toBeVisible();
  },
};

function AnswerInTimeAndRetryHarness({
  appearance,
}: Pick<SpeakPracticeProps, 'appearance'>) {
  const timerRef = useRef<StoryTimerScheduler | null>(null);
  if (!timerRef.current) {
    timerRef.current = new StoryTimerScheduler();
  }
  const adapterRef = useRef<StoryMockSpeechAdapter | null>(null);
  if (!adapterRef.current) {
    const mock = new StoryMockSpeechAdapter();
    mock.onSpeakHook = run => {
      run.listener.onSpeaking?.(run.request.runId);
      run.listener.onEnded(run.request.runId);
    };
    adapterRef.current = mock;
  }

  return (
    <PracticeSession
      content={speakingLesson}
      activityKeys={['ankiniki.example.speaking/think-for-a-second/speak']}
      appearance={appearance}
      storage={createMemoryPracticeStorage({ profileId: 'retry-speak' })}
      speechAdapter={adapterRef.current}
      speakTimer={timerRef.current}
      interruptOnBackground={false}
    />
  );
}

export const AnswerInTimeBeforeTimeoutAndRetry: Story = {
  render: args => <AnswerInTimeAndRetryHarness appearance={args.appearance} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const startButton = canvas.getByRole('button', {
      name: '開始（5秒で声に出す）',
    });
    startButton.focus();
    await expect(startButton).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    await expect(
      canvas.getByText('制限時間内に声に出して答えてください')
    ).toBeVisible();

    await userEvent.click(
      canvas.getByRole('button', { name: '言えた・答えを見る' })
    );
    await expect(
      canvas.getByText('Let me think about that for a second.')
    ).toBeVisible();
    await expect(
      canvas.getByText(
        '時間内に応答できました。答えと音声を確認して自己評価してください'
      )
    ).toBeVisible();

    // Retry aloud hides the answer and restarts the countdown.
    await userEvent.click(
      canvas.getByRole('button', { name: 'もう一度声に出す' })
    );
    await expect(
      canvas.queryByText('Let me think about that for a second.')
    ).not.toBeInTheDocument();
    await expect(
      canvas.getByText('制限時間内に声に出して答えてください')
    ).toBeVisible();
  },
};

function StopAndInterruptHarness({
  appearance,
}: Pick<SpeakPracticeProps, 'appearance'>) {
  const timerRef = useRef<StoryTimerScheduler | null>(null);
  if (!timerRef.current) {
    timerRef.current = new StoryTimerScheduler();
  }
  const adapterRef = useRef<StoryMockSpeechAdapter | null>(null);
  if (!adapterRef.current) {
    adapterRef.current = new StoryMockSpeechAdapter();
  }
  const timer = timerRef.current;
  const adapter = adapterRef.current;

  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <View className='flex flex-row flex-wrap gap-2'>
        <Button onPress={() => timer.advanceBy(10000)}>Mock: 10秒経過</Button>
        <Button
          onPress={() => {
            const run = adapter.latest();
            run?.listener.onInterrupted(
              run.request.runId,
              'OS の割り込みで読み上げが停止しました'
            );
          }}
        >
          Mock: 読み上げ中断
        </Button>
        <Button
          onPress={() => {
            const stale = adapter.runs[0];
            stale?.listener.onEnded(stale.request.runId);
          }}
        >
          Mock: 古い読み上げ終了を送信
        </Button>
      </View>
      <PracticeSession
        content={speakingLesson}
        activityKeys={['ankiniki.example.speaking/think-for-a-second/speak']}
        appearance={appearance}
        storage={createMemoryPracticeStorage({ profileId: 'stop-speak' })}
        speechAdapter={adapter}
        speakTimer={timer}
        autoStartSpeak
        interruptOnBackground={false}
      />
    </View>
  );
}

export const StopDuringCountdownAndInterruption: Story = {
  render: args => <StopAndInterruptHarness appearance={args.appearance} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '停止' }));
    await expect(
      canvas.getByText(
        'カウントダウンを停止しました（答えはまだ開いていません）'
      )
    ).toBeVisible();

    // Advancing time after stop must NOT reveal the answer.
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 10秒経過' })
    );
    await expect(
      canvas.queryByText('Let me think about that for a second.')
    ).not.toBeInTheDocument();

    // Reveal via countdown -> trigger speech interruption -> answer stays visible.
    await userEvent.click(
      canvas.getByRole('button', { name: '開始（5秒で声に出す）' })
    );
    await userEvent.click(
      canvas.getByRole('button', { name: '言えた・答えを見る' })
    );
    await expect(
      canvas.getByText('端末の音声で答えを読み上げ中（en-US）')
    ).toBeVisible();
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 読み上げ中断' })
    );
    await expect(
      canvas.getByText(
        '読み上げが中断されました（答えの確認と自己評価は続けられます）'
      )
    ).toBeVisible();
    await expect(
      canvas.getByText('Let me think about that for a second.')
    ).toBeVisible();

    // Retry speech -> stale ended event from run #1 must not end run #2.
    await userEvent.click(canvas.getByRole('button', { name: '答えを聞く' }));
    await userEvent.click(
      canvas.getByRole('button', { name: 'Mock: 古い読み上げ終了を送信' })
    );
    await expect(
      canvas.getByText('端末の音声で答えを読み上げ中（en-US）')
    ).toBeVisible();
  },
};

function SpeechFallbackHarness({
  appearance,
}: Pick<SpeakPracticeProps, 'appearance'>) {
  const adapterRef = useRef<StoryMockSpeechAdapter | null>(null);
  if (!adapterRef.current) {
    const mock = new StoryMockSpeechAdapter();
    mock.onSpeakHook = (run, attempt) => {
      if (attempt === 1) {
        run.listener.onError(run.request.runId, {
          kind: 'not-allowed',
          lang: run.request.lang,
          message: 'Blocked by autoplay policy',
        });
        return;
      }
      if (attempt === 2) {
        run.listener.onError(run.request.runId, {
          kind: 'no-voice',
          lang: run.request.lang,
          message: 'en-US に対応するローカル音声が見つかりません。',
        });
        return;
      }
      run.listener.onEnded(run.request.runId);
    };
    adapterRef.current = mock;
  }

  return (
    <PracticeSession
      content={speakingLesson}
      activityKeys={['ankiniki.example.speaking/think-for-a-second/speak']}
      appearance={appearance}
      storage={createMemoryPracticeStorage({ profileId: 'fallback-speak' })}
      speechAdapter={adapterRef.current}
      interruptOnBackground={false}
    />
  );
}

export const SpeechBlockedAndNoVoiceFallback: Story = {
  render: args => <SpeechFallbackHarness appearance={args.appearance} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '答えを見る' }));
    await expect(
      canvas.getByText('Let me think about that for a second.')
    ).toBeVisible();

    // 1st attempt: not-allowed
    await userEvent.click(canvas.getByRole('button', { name: '答えを聞く' }));
    await expect(
      canvas.getByText(
        '自動読み上げが制限されました。下のボタンから手動で聞けます'
      )
    ).toBeVisible();
    await expect(
      canvas.getByRole('button', { name: '思い出せた' })
    ).toBeVisible();

    // 2nd attempt: no-voice error still keeps rating controls usable.
    await userEvent.click(
      canvas.getByRole('button', { name: '読み上げを再試行' })
    );
    await expect(
      canvas.getByText(
        '音声を読み上げられませんでした（答えの確認と自己評価は続けられます）'
      )
    ).toBeVisible();
    await expect(
      canvas.getByRole('button', { name: '思い出せた' })
    ).toBeVisible();

    // 3rd attempt: recovers cleanly.
    await userEvent.click(
      canvas.getByRole('button', { name: '読み上げを再試行' })
    );
    await expect(
      canvas.getByRole('button', { name: '答えを聞く' })
    ).toBeVisible();
  },
};

export const UnlimitedWaitAndSpeedAdjustment: Story = {
  render: args => {
    const unlimitedLesson = {
      ...speakingLesson,
      items: [
        {
          ...speakingLesson.items[0],
          activities: [
            {
              activityId: 'speak',
              kind: 'speak' as const,
              lang: 'en-US',
              responseSeconds: 0,
            },
          ],
        },
      ],
    };
    return (
      <PracticeSession
        content={unlimitedLesson}
        appearance={args.appearance}
        storage={createMemoryPracticeStorage({ profileId: 'unlimited-speak' })}
        speechAdapter={new StoryMockSpeechAdapter()}
        autoStartSpeak
        interruptOnBackground={false}
      />
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // 0-second activity must NOT auto-reveal the answer even with autoStartSpeak.
    await expect(
      canvas.getByText(
        '声に出して答えてから、答えを見てください（制限時間なし）。'
      )
    ).toBeVisible();
    await expect(
      canvas.queryByText('Let me think about that for a second.')
    ).not.toBeInTheDocument();

    await userEvent.click(
      canvas.getByRole('button', { name: '読み上げ速度 0.75x' })
    );
    await expect(
      canvas.getByRole('button', { name: '読み上げ速度 0.75x' })
    ).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(
      canvas.getByRole('button', { name: '制限時間を1秒増やす' })
    );
    await expect(canvas.getByText('制限時間：1秒')).toBeVisible();
  },
};

export const DarkAndNarrowSpeakPractice: Story = {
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
      content={speakingLesson}
      activityKeys={['ankiniki.example.speaking/think-for-a-second/speak']}
      appearance={args.appearance}
      storage={createMemoryPracticeStorage({ profileId: 'dark-speak' })}
      speechAdapter={new StoryMockSpeechAdapter()}
      interruptOnBackground={false}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const card = canvas.getByRole('group', { name: speakingLesson.title });
    await expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
    await expect(getComputedStyle(card).backgroundColor).toBe(
      'rgb(30, 43, 36)'
    );
  },
};
