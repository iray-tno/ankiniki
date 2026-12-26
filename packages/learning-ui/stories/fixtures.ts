import {
  ContentPackageSchema,
  ContentPackageV2Schema,
  WEB_BUNDLE_FORMAT,
  WEB_BUNDLE_FORMAT_VERSION,
  WebContentBundleSchema,
} from '@ankiniki/shared';
import source from '../../../docs/examples/content/basic-practice/content.json';
import markdownSource from '../../../docs/examples/content/markdown-practice/content.json';
import speakingSource from '../../../docs/examples/content/speaking/content.json';
import cueAudioUrl from '../../../docs/examples/content/basic-practice/audio/cue.wav';

export { cueAudioUrl };
export const lesson = ContentPackageSchema.parse(source);
export const firstItem = lesson.items[0];
export const markdownLesson = ContentPackageV2Schema.parse(markdownSource);

export const audioDrillLesson = ContentPackageV2Schema.parse({
  format: 'ankiniki-content',
  formatVersion: 2,
  packageId: 'ankiniki.example.audio-drill',
  revision: 1,
  title: '音声応答ドリル（モック検証用）',
  visibility: 'public',
  license: 'MIT',
  items: [
    {
      itemId: 'morning-greeting',
      prompt: {
        format: 'plain',
        text: '合図音のあとに、朝の挨拶を英語で声に出してください。',
      },
      answer: {
        format: 'plain',
        text: 'Good morning.',
      },
      explanation: {
        format: 'plain',
        text: '問題音声と模範音声の両方を持つ練習項目の例です。',
      },
      activities: [
        {
          activityId: 'spoken-response',
          kind: 'audio-response',
          promptAudioId: 'practice-cue',
          answerAudioId: 'model-cue',
          responseSeconds: 2,
        },
      ],
    },
    {
      itemId: 'evening-greeting',
      prompt: {
        format: 'plain',
        text: '合図音のあとに、夜の挨拶を英語で声に出してください。',
      },
      answer: {
        format: 'plain',
        text: 'Good evening.',
      },
      explanation: {
        format: 'plain',
        text: '問題音声のみを持つ 2 問目の例です。',
      },
      activities: [
        {
          activityId: 'spoken-response',
          kind: 'audio-response',
          promptAudioId: 'practice-cue',
          responseSeconds: 1,
        },
      ],
    },
  ],
  assets: [
    {
      assetId: 'practice-cue',
      kind: 'audio',
      path: 'audio/cue.wav',
      mediaType: 'audio/wav',
      byteLength: 16044,
      sha256:
        '8fa1e39eaac38c3a6aa94bc2953c50f4e258a373fae084d36a99740c731f4abc',
      visibility: 'public',
      license: 'MIT',
    },
    {
      assetId: 'model-cue',
      kind: 'audio',
      path: 'audio/model-cue.wav',
      mediaType: 'audio/wav',
      byteLength: 16044,
      sha256:
        '8fa1e39eaac38c3a6aa94bc2953c50f4e258a373fae084d36a99740c731f4abc',
      visibility: 'public',
      license: 'MIT',
    },
  ],
});

export const markdownWebBundle = WebContentBundleSchema.parse({
  format: WEB_BUNDLE_FORMAT,
  formatVersion: WEB_BUNDLE_FORMAT_VERSION,
  packageId: markdownLesson.packageId,
  revision: markdownLesson.revision,
  title: markdownLesson.title,
  visibility: 'public',
  license: markdownLesson.license,
  modifiedAt: '2026-10-15T12:00:00Z',
  apkg: {
    path: `${markdownLesson.packageId}.apkg`,
    byteLength: 20480,
    sha256: 'a'.repeat(64),
  },
  content: markdownLesson,
});

export const basicWebBundle = WebContentBundleSchema.parse({
  format: WEB_BUNDLE_FORMAT,
  formatVersion: WEB_BUNDLE_FORMAT_VERSION,
  packageId: lesson.packageId,
  revision: lesson.revision,
  title: lesson.title,
  visibility: 'public',
  license: lesson.license,
  modifiedAt: '2026-10-14T12:00:00Z',
  apkg: {
    path: `${lesson.packageId}.apkg`,
    byteLength: 19456,
    sha256: 'b'.repeat(64),
  },
  content: lesson,
});

export const speakingLesson = ContentPackageV2Schema.parse(speakingSource);
export const speakingWebBundle = WebContentBundleSchema.parse({
  format: WEB_BUNDLE_FORMAT,
  formatVersion: WEB_BUNDLE_FORMAT_VERSION,
  packageId: speakingLesson.packageId,
  revision: speakingLesson.revision,
  title: speakingLesson.title,
  visibility: 'public',
  license: speakingLesson.license,
  modifiedAt: '2026-12-24T12:00:00Z',
  apkg: {
    path: `${speakingLesson.packageId}.apkg`,
    byteLength: 19456,
    sha256: 'c'.repeat(64),
  },
  content: speakingLesson,
});
