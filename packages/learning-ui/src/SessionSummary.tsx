import { Button, Heading, Paragraph, Text, View } from '@hozo/core';
import type {
  PracticePersistenceStatus,
  PracticeSessionSummary,
} from '@ankiniki/learning';

export interface SessionSummaryProps {
  title: string;
  packageId: string;
  revision: number;
  license?: string;
  summary: PracticeSessionSummary;
  persistenceStatus: PracticePersistenceStatus;
  persistenceMessage?: string;
  appearance?: 'light' | 'dark';
  onRestart: () => void;
  onRetryNeedsReview?: () => void;
}

function persistenceNotice(
  status: PracticePersistenceStatus,
  message?: string
): string | null {
  switch (status) {
    case 'saved':
      return 'このブラウザのローカル保存に今回の自己評価を記録しました（別サイトやAnkiへ自動同期されません）。';
    case 'unavailable':
      return message
        ? `この環境では記録を保存できません（${message}）。練習セッション自体はそのまま利用できます。`
        : 'この環境では記録を保存できませんが、練習セッション自体はそのまま利用できます。';
    case 'error':
      return message
        ? `記録の保存に失敗しました（未保存です：${message}）。`
        : '記録の保存に失敗しました（未保存です）。';
    case 'idle':
      return null;
  }
}

export function SessionSummary({
  title,
  packageId,
  revision,
  license,
  summary,
  persistenceStatus,
  persistenceMessage,
  appearance = 'light',
  onRestart,
  onRetryNeedsReview,
}: SessionSummaryProps) {
  const dark = appearance === 'dark';
  const notice = persistenceNotice(persistenceStatus, persistenceMessage);
  return (
    <View
      role='group'
      accessibilityLabel={`${title} 練習完了`}
      className={
        dark
          ? 'flex w-full min-w-0 max-w-2xl flex-col gap-5 rounded-2xl border border-line-night bg-surface-night p-6 text-ink-night shadow-sm sm:p-8'
          : 'flex w-full min-w-0 max-w-2xl flex-col gap-5 rounded-2xl border border-line bg-surface p-6 text-ink shadow-sm sm:p-8'
      }
    >
      <View className='flex flex-col gap-1'>
        <Text
          className={
            dark
              ? 'text-xs font-semibold uppercase tracking-widest text-muted-night'
              : 'text-xs font-semibold uppercase tracking-widest text-muted'
          }
        >
          Session complete
        </Text>
        <Heading level={2} className='text-xl font-semibold'>
          練習完了：{title}
        </Heading>
      </View>

      <View
        className={
          dark
            ? 'flex flex-col gap-2 rounded-xl bg-inset-night p-4'
            : 'flex flex-col gap-2 rounded-xl bg-inset p-4'
        }
      >
        <Paragraph className='m-0 text-base font-medium'>
          振り返った問題：{summary.completedCount}問（自己評価の内訳）
        </Paragraph>
        <Text
          className={dark ? 'text-sm text-muted-night' : 'text-sm text-muted'}
        >
          思い出せた：{summary.counts.recalled} ・ あいまい：
          {summary.counts.unsure} ・ もう一度：{summary.counts.again}
        </Text>
      </View>

      {notice && (
        <Text
          role='status'
          className={dark ? 'text-xs text-muted-night' : 'text-xs text-muted'}
        >
          {notice}
        </Text>
      )}

      <View className='flex flex-row flex-wrap gap-3'>
        {summary.needsReviewCount > 0 && onRetryNeedsReview && (
          <Button
            className={
              dark
                ? 'min-h-11 rounded-xl bg-accent-night px-4 py-2.5 text-sm font-semibold text-on-accent-night hover:bg-accent-hover-night focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
                : 'min-h-11 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
            }
            onPress={onRetryNeedsReview}
          >
            見直し項目だけ繰り返す（{summary.needsReviewCount}問）
          </Button>
        )}
        <Button
          className={
            dark
              ? 'min-h-11 rounded-xl border border-line-night bg-inset-night px-4 py-2.5 text-sm font-semibold text-ink-night focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
              : 'min-h-11 rounded-xl border border-line bg-inset px-4 py-2.5 text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
          }
          onPress={onRestart}
        >
          最初からもう一度
        </Button>
      </View>

      <View
        className={
          dark
            ? 'flex flex-col gap-1 border-t border-line-night pt-4'
            : 'flex flex-col gap-1 border-t border-line pt-4'
        }
      >
        <Text
          className={dark ? 'text-xs text-muted-night' : 'text-xs text-muted'}
        >
          {packageId} · revision {revision}
        </Text>
        {license && (
          <Text
            className={dark ? 'text-xs text-muted-night' : 'text-xs text-muted'}
          >
            配布条件：{license}
          </Text>
        )}
      </View>
    </View>
  );
}
