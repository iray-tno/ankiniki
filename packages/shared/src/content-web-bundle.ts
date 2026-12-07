import { z } from 'zod';
import {
  AnyContentPackageSchema,
  isPortableContentPath,
} from './content-package';

export const WEB_BUNDLE_FORMAT = 'ankiniki-web-bundle';
export const WEB_BUNDLE_FORMAT_VERSION = 1;

const identity = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const nonBlankText = z.string().refine(value => value.trim().length > 0, {
  message: 'Text must contain a non-whitespace character',
});

export const WebContentApkgSchema = z
  .object({
    path: z
      .string()
      .refine(
        value =>
          isPortableContentPath(value) &&
          value.endsWith('.apkg') &&
          value.toLowerCase() !== 'collection.apkg',
        'Expected a portable relative .apkg path other than collection.apkg'
      ),
    byteLength: z.number().int().safe().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const WebContentBundleSchema = z
  .object({
    format: z.literal(WEB_BUNDLE_FORMAT),
    formatVersion: z.literal(WEB_BUNDLE_FORMAT_VERSION),
    packageId: identity,
    revision: z.number().int().safe().positive(),
    title: nonBlankText,
    visibility: z.literal('public'),
    license: nonBlankText,
    modifiedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
    apkg: WebContentApkgSchema,
    content: AnyContentPackageSchema,
  })
  .strict()
  .superRefine((bundle, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (bundle.content.visibility !== 'public' || !bundle.content.license) {
      issue(
        ['content', 'visibility'],
        'Public Web bundle content must be explicitly public with a license'
      );
    }
    bundle.content.assets.forEach((asset, index) => {
      if (asset.visibility !== 'public' || !asset.license) {
        issue(
          ['content', 'assets', index, 'visibility'],
          `Asset ${asset.assetId} must be explicitly public with a license`
        );
      }
    });
    if (bundle.content.packageId !== bundle.packageId) {
      issue(['packageId'], 'Web bundle packageId must match content.packageId');
    }
    if (bundle.content.revision !== bundle.revision) {
      issue(['revision'], 'Web bundle revision must match content.revision');
    }
    if (bundle.content.title !== bundle.title) {
      issue(['title'], 'Web bundle title must match content.title');
    }
    if (bundle.content.license !== bundle.license) {
      issue(['license'], 'Web bundle license must match content.license');
    }
  });

export type WebContentApkg = z.infer<typeof WebContentApkgSchema>;
export type WebContentBundle = z.infer<typeof WebContentBundleSchema>;
