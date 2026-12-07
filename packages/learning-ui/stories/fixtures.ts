import { ContentPackageSchema, ContentPackageV2Schema } from '@ankiniki/shared';
import source from '../../../docs/examples/content/basic-practice/content.json';
import markdownSource from '../../../docs/examples/content/markdown-practice/content.json';

export const lesson = ContentPackageSchema.parse(source);
export const firstItem = lesson.items[0];
export const markdownLesson = ContentPackageV2Schema.parse(markdownSource);
