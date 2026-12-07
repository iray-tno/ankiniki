import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  WEB_BUNDLE_FORMAT,
  WEB_BUNDLE_FORMAT_VERSION,
  WebContentBundleSchema,
  type WebContentBundle,
} from '../content-web-bundle';

const v2Content = JSON.parse(
  readFileSync(
    new URL(
      '../../../../docs/examples/content/markdown-practice/content.json',
      import.meta.url
    ),
    'utf8'
  )
);

function makeBundle(): WebContentBundle {
  return {
    format: WEB_BUNDLE_FORMAT,
    formatVersion: WEB_BUNDLE_FORMAT_VERSION,
    packageId: v2Content.packageId,
    revision: v2Content.revision,
    title: v2Content.title,
    visibility: 'public',
    license: v2Content.license,
    modifiedAt: '2026-10-15T12:00:00Z',
    apkg: {
      path: 'ankiniki.example.markdown-practice.apkg',
      byteLength: 4096,
      sha256: 'a'.repeat(64),
    },
    content: structuredClone(v2Content),
  };
}

describe('public Web content bundle contract', () => {
  it('accepts a public bundle whose metadata matches its embedded content', () => {
    const parsed = WebContentBundleSchema.parse(makeBundle());
    expect(parsed.revision).toBe(parsed.content.revision);
    expect(parsed.apkg.path).toBe('ankiniki.example.markdown-practice.apkg');
  });

  it('rejects private content, private assets, revision mismatches, unsafe APKG names and personal progress', () => {
    const privatePkg = makeBundle();
    privatePkg.content.visibility = 'private';
    expect(WebContentBundleSchema.safeParse(privatePkg).success).toBe(false);

    const privateAsset = makeBundle();
    privateAsset.content.assets[0].visibility = 'private';
    expect(WebContentBundleSchema.safeParse(privateAsset).success).toBe(false);

    const revMismatch = makeBundle();
    revMismatch.revision = 99;
    expect(WebContentBundleSchema.safeParse(revMismatch).success).toBe(false);

    const unsafeApkg = makeBundle();
    unsafeApkg.apkg.path = 'collection.apkg';
    expect(WebContentBundleSchema.safeParse(unsafeApkg).success).toBe(false);

    const traversalApkg = makeBundle();
    traversalApkg.apkg.path = '../escape.apkg';
    expect(WebContentBundleSchema.safeParse(traversalApkg).success).toBe(false);

    expect(
      WebContentBundleSchema.safeParse({
        ...makeBundle(),
        attempts: [],
      }).success
    ).toBe(false);
  });
});
