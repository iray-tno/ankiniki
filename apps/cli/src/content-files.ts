import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  AnyContentPackageSchema,
  assertPublicContent,
  type AnyContentPackage,
} from '@ankiniki/shared';

export interface ContentValidationOptions {
  public?: boolean;
  json?: boolean;
}

type Asset = AnyContentPackage['assets'][number];

export interface MeasuredContentAsset {
  assetPath: string;
  byteLength: number;
  sha256: string;
}

export function resolveContentAssetPath(
  root: string,
  assetId: string,
  relativeAssetPath: string
): string {
  const assetPath = fs.realpathSync(
    path.join(root, ...relativeAssetPath.split('/'))
  );
  const relative = path.relative(root, assetPath);
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Asset ${assetId} resolves outside the package directory`);
  }
  if (!fs.statSync(assetPath).isFile()) {
    throw new Error(`Asset ${assetId} must refer to a regular file`);
  }
  return assetPath;
}

export function measureContentAsset(
  root: string,
  assetId: string,
  relativeAssetPath: string
): MeasuredContentAsset {
  const assetPath = resolveContentAssetPath(root, assetId, relativeAssetPath);
  const descriptor = fs.openSync(assetPath, 'r');
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const hash = createHash('sha256');
    let byteLength = 0;
    let count: number;
    while (
      (count = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0
    ) {
      hash.update(buffer.subarray(0, count));
      byteLength += count;
    }
    return { assetPath, byteLength, sha256: hash.digest('hex') };
  } finally {
    fs.closeSync(descriptor);
  }
}

function checkIntegrity(asset: Asset, byteLength: number, sha256: string) {
  if (byteLength !== asset.byteLength) {
    throw new Error(
      `Asset ${asset.assetId} byte length does not match its declaration`
    );
  }
  if (sha256 !== asset.sha256) {
    throw new Error(
      `Asset ${asset.assetId} SHA-256 does not match its declaration`
    );
  }
}

export function readContentAsset(root: string, asset: Asset): Buffer {
  const bytes = fs.readFileSync(
    resolveContentAssetPath(root, asset.assetId, asset.path)
  );
  checkIntegrity(
    asset,
    bytes.length,
    createHash('sha256').update(bytes).digest('hex')
  );
  return bytes;
}

/** Parses and schema-validates a manifest without reading its audio files. */
export function parseContentManifest(filePath: string): {
  content: AnyContentPackage;
  manifestPath: string;
} {
  const manifestPath = fs.realpathSync(path.resolve(filePath));
  const input: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const result = AnyContentPackageSchema.safeParse(input);
  if (!result.success) {
    throw new Error(
      `Invalid content package: ${result.error.issues
        .map(issue => `${issue.path.join('.') || 'package'}: ${issue.message}`)
        .join('; ')}`
    );
  }
  return { content: result.data, manifestPath };
}

export function loadContentFile(
  filePath: string,
  options: ContentValidationOptions = {}
) {
  const { content, manifestPath } = parseContentManifest(filePath);
  const root = path.dirname(manifestPath);
  if (options.public) {
    assertPublicContent(content);
  }
  const assetPaths = new Map<string, string>();
  for (const asset of content.assets) {
    const measured = measureContentAsset(root, asset.assetId, asset.path);
    checkIntegrity(asset, measured.byteLength, measured.sha256);
    assetPaths.set(asset.assetId, measured.assetPath);
  }
  return { content, manifestPath, root, assetPaths };
}

export function validateContentFile(
  filePath: string,
  options: ContentValidationOptions = {}
) {
  const { content } = loadContentFile(filePath, options);
  return {
    valid: true as const,
    packageId: content.packageId,
    revision: content.revision,
    visibility: content.visibility,
    itemCount: content.items.length,
    activityCount: content.items.reduce(
      (sum, item) => sum + item.activities.length,
      0
    ),
    assetCount: content.assets.length,
    checkedForPublication: options.public === true,
  };
}
