import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { Article, Heading, Paragraph, View } from '@hozo/core';
import {
  createMemoryPracticeStorage,
  createUnavailablePracticeStorage,
} from '@ankiniki/learning';
import { ArticlePracticeWidget } from '@ankiniki/learning-ui';
import {
  basicWebBundle,
  markdownWebBundle,
  speakingWebBundle,
} from './fixtures';

const meta = {
  title: 'Learning/ArticlePracticeWidget',
  component: ArticlePracticeWidget,
  argTypes: { appearance: { control: false }, storage: { control: false } },
  args: {
    bundle: markdownWebBundle,
    apkgBaseUrl: '/downloads/lessons/',
    onOpenSource: fn(),
    onDownloadApkg: fn(),
  },
} satisfies Meta<typeof ArticlePracticeWidget>;

export default meta;
type Story = StoryObj<typeof meta>;

export const FullSessionAndSummary: Story = {
  render: args => (
    <ArticlePracticeWidget
      {...args}
      storage={createMemoryPracticeStorage({ profileId: 'story-reader' })}
    />
  ),
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('問題 1 / 3')).toBeVisible();
    await expect(
      canvas.queryByRole('button', { name: '思い出せた' })
    ).not.toBeInTheDocument();

    const apkgLink = canvas.getByRole('link', {
      name: /Ankiデッキをダウンロード/,
    });
    await expect(apkgLink).toHaveAttribute(
      'href',
      `/downloads/lessons/${markdownWebBundle.apkg.path}`
    );
    await userEvent.click(apkgLink);
    await expect(args.onDownloadApkg).toHaveBeenCalledWith(
      `/downloads/lessons/${markdownWebBundle.apkg.path}`
    );

    // Step 1 -> recalled
    await userEvent.click(canvas.getByRole('button', { name: '答えを見る' }));
    await userEvent.click(canvas.getByRole('button', { name: '思い出せた' }));
    await expect(canvas.getByText('問題 2 / 3')).toBeVisible();

    // Step 2 -> unsure
    await userEvent.click(canvas.getByRole('button', { name: '答えを見る' }));
    await userEvent.click(canvas.getByRole('button', { name: 'あいまい' }));
    await expect(canvas.getByText('問題 3 / 3')).toBeVisible();

    // Step 3 -> again -> summary
    await userEvent.click(canvas.getByRole('button', { name: '答えを見る' }));
    await userEvent.click(canvas.getByRole('button', { name: 'もう一度' }));

    await expect(
      canvas.getByRole('heading', { name: /練習完了/ })
    ).toBeVisible();
    await expect(
      canvas.getByText('思い出せた：1 ・ あいまい：1 ・ もう一度：1')
    ).toBeVisible();
    await expect(
      canvas.getByText(
        /このブラウザのローカル保存に今回の自己評価を記録しました/
      )
    ).toBeVisible();
    await expect(canvas.queryByText(/正答率/)).not.toBeInTheDocument();

    // Retry only needs-review items (2 items)
    await userEvent.click(
      canvas.getByRole('button', { name: '見直し項目だけ繰り返す（2問）' })
    );
    await expect(canvas.getByText('問題 1 / 2')).toBeVisible();
  },
};

export const TwoIndependentWidgetsInArticle: Story = {
  render: args => (
    <Article className='flex w-full min-w-0 max-w-2xl flex-col gap-8'>
      <View className='flex flex-col gap-2'>
        <Heading level={1} className='text-2xl font-bold'>
          技術記事内の複数ウィジェット独立性チェック
        </Heading>
        <Paragraph className='m-0 text-base'>
          同じ記事内に複数の練習ウィジェットを配置しても、進行・答えの開閉・ダウンロード導線は互いに干渉しません。
        </Paragraph>
      </View>
      <ArticlePracticeWidget
        {...args}
        bundle={markdownWebBundle}
        activityKinds={['recall']}
        storage={createMemoryPracticeStorage({ profileId: 'article-reader' })}
      />
      <ArticlePracticeWidget
        {...args}
        bundle={basicWebBundle}
        activityKinds={['recall']}
        storage={createMemoryPracticeStorage({ profileId: 'article-reader' })}
      />
    </Article>
  ),
  play: async ({ canvasElement }) => {
    const sections = within(canvasElement).getAllByRole('region');
    expect(sections).toHaveLength(2);
    const first = within(sections[0]);
    const second = within(sections[1]);

    await expect(first.getByText('問題 1 / 2')).toBeVisible();
    await expect(second.getByText('問題 1 / 3')).toBeVisible();

    await userEvent.click(first.getByRole('button', { name: '答えを見る' }));
    await userEvent.click(first.getByRole('button', { name: '思い出せた' }));

    await expect(first.getByText('問題 2 / 2')).toBeVisible();
    await expect(second.getByText('問題 1 / 3')).toBeVisible();
    await expect(
      second.queryByRole('heading', { name: '答え' })
    ).not.toBeInTheDocument();
  },
};

export const StorageUnavailableStillWorks: Story = {
  render: args => (
    <ArticlePracticeWidget
      {...args}
      activityKeys={[
        'ankiniki.example.markdown-practice/binary-search-midpoint/recall',
      ]}
      storage={createUnavailablePracticeStorage('ブラウザ設定で保存が無効です')}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '答えを見る' }));
    await userEvent.click(canvas.getByRole('button', { name: '思い出せた' }));
    await expect(
      canvas.getByRole('heading', { name: /練習完了/ })
    ).toBeVisible();
    await expect(
      canvas.getByText(/この環境では記録を保存できません/)
    ).toBeVisible();
    await expect(
      canvas.queryByText(/ローカル保存に今回の自己評価を記録しました/)
    ).not.toBeInTheDocument();
  },
};

export const SpeakingAsksForTheAnswerAloud: Story = {
  args: { bundle: speakingWebBundle },
  render: args => (
    <ArticlePracticeWidget
      {...args}
      storage={createMemoryPracticeStorage({ profileId: 'speaker' })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText(/声に出して答えてから、答えを見てください（目安：5秒）/)
    ).toBeVisible();
    const answer = 'Let me think about that for a second.';
    await expect(canvas.queryByText(answer)).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: '答えを見る' }));
    await expect(canvas.getByText(answer)).toBeVisible();
  },
};

export const DarkAndNarrowWidget: Story = {
  globals: { theme: 'dark' },
  decorators: [
    Story => (
      <div style={{ width: 280, maxWidth: '100%', minWidth: 0 }}>
        <Story />
      </div>
    ),
  ],
  render: args => (
    <ArticlePracticeWidget
      {...args}
      activityKeys={[
        'ankiniki.example.markdown-practice/binary-search-midpoint/recall',
      ]}
      storage={createMemoryPracticeStorage({ profileId: 'dark-reader' })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '答えを見る' }));
    const region = canvas.getByRole('region');
    await expect(region.scrollWidth).toBeLessThanOrEqual(
      region.clientWidth + 1
    );
    await userEvent.click(canvas.getByRole('button', { name: '思い出せた' }));
    await expect(
      canvas.getByRole('heading', { name: /練習完了/ })
    ).toBeVisible();
    await expect(region.scrollWidth).toBeLessThanOrEqual(
      region.clientWidth + 1
    );
  },
};
