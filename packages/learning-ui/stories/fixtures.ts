import {
  ContentPackageSchema,
  ContentPackageV2Schema,
  WEB_BUNDLE_FORMAT,
  WEB_BUNDLE_FORMAT_VERSION,
  WebContentBundleSchema,
} from '@ankiniki/shared';
import source from '../../../docs/examples/content/basic-practice/content.json';
import markdownSource from '../../../docs/examples/content/markdown-practice/content.json';

export const lesson = ContentPackageSchema.parse(source);
export const firstItem = lesson.items[0];
export const markdownLesson = ContentPackageV2Schema.parse(markdownSource);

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
