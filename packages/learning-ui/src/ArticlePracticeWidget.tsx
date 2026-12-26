import { useMemo, type ReactNode } from 'react';
import { Heading, Link, Section, Text, View } from '@hozo/core';
import type { ContentActivity, WebContentBundle } from '@ankiniki/shared';
import {
  createBaseUrlAudioAssetResolver,
  type AudioAssetResolver,
  type AudioPlaybackAdapter,
  type AudioTimerScheduler,
  type PracticeSessionRecord,
  type PracticeStep,
  type PracticeStorageAdapter,
  type SpeechSynthesisAdapter,
} from '@ankiniki/learning';
import { PracticeSession } from './PracticeSession';

export interface ArticlePracticeWidgetProps {
  bundle: WebContentBundle;
  /** Optional base URL prefix for the matching-revision `.apkg` download link. */
  apkgBaseUrl?: string;
  /** Optional base URL prefix for public audio assets in `audio-response` steps. */
  assetBaseUrl?: string;
  /** Optional custom resolver for `audio-response` assets (overrides `assetBaseUrl`). */
  resolveAudioAsset?: AudioAssetResolver;
  /** Optional custom playback adapter for `audio-response` steps. */
  audioAdapter?: AudioPlaybackAdapter;
  /** Optional custom timer scheduler for `audio-response` waits. */
  audioTimer?: AudioTimerScheduler;
  /** Initial audio-first preference for `audio-response` steps. */
  defaultAudioFirst?: boolean;
  /** Optional custom local TTS adapter for `speak` steps. */
  speechAdapter?: SpeechSynthesisAdapter | null;
  /** Optional custom timer scheduler for `speak` countdowns. */
  speakTimer?: AudioTimerScheduler;
  /** Automatically start `speak` countdowns for daily timed sessions. */
  autoStartSpeak?: boolean;
  /** Interrupt active audio/speak drills if the document moves to background. */
  interruptOnBackground?: boolean;
  activityKinds?: ReadonlyArray<ContentActivity['kind']>;
  activityKeys?: ReadonlyArray<string>;
  appearance?: 'light' | 'dark';
  storage?: PracticeStorageAdapter | null;
  profileId?: string;
  onOpenSource?: (url: string) => void;
  onDownloadApkg?: (url: string) => void;
  renderAudio?: (step: PracticeStep) => ReactNode;
  onComplete?: (record: PracticeSessionRecord) => void;
}

function resolveApkgUrl(baseUrl: string | undefined, apkgPath: string): string {
  if (!baseUrl) {
    return apkgPath;
  }
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${normalizedBase}${apkgPath}`;
}

/**
 * Self-contained article practice widget backed by a public WebContentBundle.
 * Requires no account, backend server, or Anki installation. Multiple widgets
 * on the same article page keep completely independent session state.
 */
export function ArticlePracticeWidget({
  bundle,
  apkgBaseUrl,
  assetBaseUrl,
  resolveAudioAsset,
  audioAdapter,
  audioTimer,
  defaultAudioFirst,
  speechAdapter,
  speakTimer,
  autoStartSpeak,
  interruptOnBackground,
  activityKinds,
  activityKeys,
  appearance = 'light',
  storage,
  profileId,
  onOpenSource,
  onDownloadApkg,
  renderAudio,
  onComplete,
}: ArticlePracticeWidgetProps) {
  const dark = appearance === 'dark';
  const apkgUrl = resolveApkgUrl(apkgBaseUrl, bundle.apkg.path);
  const effectiveAudioResolver = useMemo<AudioAssetResolver | undefined>(() => {
    if (resolveAudioAsset) {
      return resolveAudioAsset;
    }
    if (assetBaseUrl !== undefined) {
      return createBaseUrlAudioAssetResolver(assetBaseUrl);
    }
    return undefined;
  }, [resolveAudioAsset, assetBaseUrl]);

  return (
    <Section
      accessibilityLabel={`${bundle.title} 記事内練習`}
      className='flex w-full min-w-0 max-w-2xl flex-col gap-4'
    >
      <PracticeSession
        content={bundle.content}
        activityKinds={activityKinds}
        activityKeys={activityKeys}
        appearance={appearance}
        storage={storage}
        profileId={profileId}
        onOpenSource={onOpenSource}
        onComplete={onComplete}
        renderAudio={renderAudio}
        resolveAudioAsset={effectiveAudioResolver}
        audioAdapter={audioAdapter}
        audioTimer={audioTimer}
        defaultAudioFirst={defaultAudioFirst}
        speechAdapter={speechAdapter}
        speakTimer={speakTimer}
        autoStartSpeak={autoStartSpeak}
        interruptOnBackground={interruptOnBackground}
      />
      <View
        className={
          dark
            ? 'flex flex-col gap-2 rounded-2xl border border-line-night bg-inset-night p-4 text-ink-night'
            : 'flex flex-col gap-2 rounded-2xl border border-line bg-inset p-4 text-ink'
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
          Ankiで継続学習する（revision {bundle.revision}）
        </Heading>
        <Link
          href={apkgUrl}
          download={bundle.apkg.path}
          className={
            dark
              ? 'text-sm font-semibold text-accent-night underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
              : 'text-sm font-semibold text-accent underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
          }
          onPress={
            onDownloadApkg
              ? event => {
                  event.preventDefault();
                  onDownloadApkg(apkgUrl);
                }
              : undefined
          }
        >
          Ankiデッキをダウンロード（{bundle.apkg.path}）
        </Link>
        <Text
          className={dark ? 'text-xs text-muted-night' : 'text-xs text-muted'}
        >
          {bundle.packageId} · revision {bundle.revision} · 配布条件：
          {bundle.license}
        </Text>
      </View>
    </Section>
  );
}
