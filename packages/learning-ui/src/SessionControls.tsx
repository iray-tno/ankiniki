import { Button, Heading, Text, View } from '@hozo/core';
import { SELF_RATING_OPTIONS, type SelfRating } from '@ankiniki/learning';

export interface SessionControlsProps {
  currentIndex: number;
  totalSteps: number;
  revealed: boolean;
  appearance?: 'light' | 'dark';
  onRate: (rating: SelfRating) => void;
}

export function SessionControls({
  currentIndex,
  totalSteps,
  revealed,
  appearance = 'light',
  onRate,
}: SessionControlsProps) {
  const dark = appearance === 'dark';
  return (
    <View className='flex w-full min-w-0 max-w-2xl flex-col gap-3'>
      <Text
        role='status'
        className={
          dark
            ? 'text-sm font-medium text-muted-night'
            : 'text-sm font-medium text-muted'
        }
      >
        問題 {currentIndex + 1} / {totalSteps}
      </Text>
      {revealed && (
        <View
          role='group'
          accessibilityLabel='自己評価'
          className={
            dark
              ? 'flex flex-col gap-3 rounded-2xl border border-line-night bg-surface-night p-4 text-ink-night'
              : 'flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 text-ink'
          }
        >
          <Heading
            level={3}
            className={
              dark
                ? 'text-sm font-semibold text-muted-night'
                : 'text-sm font-semibold text-muted'
            }
          >
            自己評価を選んで次へ
          </Heading>
          <View className='flex flex-row flex-wrap gap-2'>
            {SELF_RATING_OPTIONS.map(option => {
              const primary = option.rating === 'recalled';
              const className = primary
                ? dark
                  ? 'min-h-11 flex-1 rounded-xl bg-accent-night px-4 py-2.5 text-sm font-semibold text-on-accent-night hover:bg-accent-hover-night focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
                  : 'min-h-11 flex-1 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
                : dark
                  ? 'min-h-11 flex-1 rounded-xl border border-line-night bg-inset-night px-4 py-2.5 text-sm font-semibold text-ink-night focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
                  : 'min-h-11 flex-1 rounded-xl border border-line bg-inset px-4 py-2.5 text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
              return (
                <Button
                  key={option.rating}
                  className={className}
                  accessibilityHint={option.description}
                  onPress={() => onRate(option.rating)}
                >
                  {option.label}
                </Button>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}
