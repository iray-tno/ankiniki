import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CONTENT_FORMAT,
  CONTENT_FORMAT_VERSION_V2,
  ContentAuthoringError,
  ContentPackageV2Schema,
  assertPublicContent,
  parseLessonMarkdown,
  type ContentAudioMediaType,
  type ContentPackageV2,
} from '@ankiniki/shared';
import {
  measureContentAsset,
  type ContentValidationOptions,
} from './content-files';

export interface ContentBuildOptions extends ContentValidationOptions {
  force?: boolean;
}

const EXTENSION_MEDIA_TYPES: Record<string, ContentAudioMediaType> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
};

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function inferAudioMediaType(
  assetPath: string,
  line: number,
  filePath: string
): ContentAudioMediaType {
  const ext = path.extname(assetPath).toLowerCase();
  const mediaType = EXTENSION_MEDIA_TYPES[ext];
  if (!mediaType) {
    throw new ContentAuthoringError(
      `Cannot infer audio mediaType from "${assetPath}"; use .wav, .mp3, .m4a, .ogg or declare mediaType explicitly`,
      line,
      filePath
    );
  }
  return mediaType;
}

function assertBuildOutput(
  outputPath: string,
  protectedPaths: string[],
  force: boolean
) {
  if (path.extname(outputPath).toLowerCase() !== '.json') {
    throw new Error('Choose a compiled manifest filename ending in .json');
  }
  const stat = fs.lstatSync(outputPath, { throwIfNoEntry: false });
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('Output must be a regular file, not a link or directory');
    }
    const realOutput = fs.realpathSync(outputPath);
    if (protectedPaths.some(input => samePath(input, realOutput))) {
      throw new Error('Output cannot replace a lesson input');
    }
    if (!force) {
      throw new Error(
        'Output already exists; choose another path or use --force'
      );
    }
  }
}

export function buildContentFromMarkdown(
  sourcePath: string,
  output: string,
  options: ContentBuildOptions = {}
) {
  const realSourcePath = fs.realpathSync(path.resolve(sourcePath));
  const sourceRoot = path.dirname(realSourcePath);
  const raw = fs.readFileSync(realSourcePath, 'utf8');
  const parsed = parseLessonMarkdown(raw, { filePath: sourcePath });

  if (options.public) {
    if (parsed.visibility !== 'public' || !parsed.license) {
      throw new ContentAuthoringError(
        'Package must be explicitly public with a license declaration',
        1,
        sourcePath
      );
    }
    for (const asset of parsed.assets) {
      if (asset.visibility !== 'public' || !asset.license) {
        throw new ContentAuthoringError(
          `Asset ${asset.assetId} must be explicitly public with a license declaration`,
          asset.line,
          sourcePath
        );
      }
    }
  }

  const outputPath = path.resolve(output);
  assertBuildOutput(outputPath, [realSourcePath], options.force === true);
  const outputDir = fs.realpathSync(path.dirname(outputPath));
  if (parsed.assets.length > 0 && !samePath(outputDir, sourceRoot)) {
    throw new Error(
      'Lessons with local audio assets must be built into the same directory as the source Markdown so relative asset paths remain valid'
    );
  }

  const assetRealPaths: string[] = [];
  const assets: ContentPackageV2['assets'] = parsed.assets.map(draft => {
    const mediaType =
      draft.mediaType ??
      inferAudioMediaType(draft.path, draft.line, sourcePath);
    let measured;
    try {
      measured = measureContentAsset(sourceRoot, draft.assetId, draft.path);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ContentAuthoringError(message, draft.line, sourcePath);
    }
    assetRealPaths.push(measured.assetPath);
    return {
      assetId: draft.assetId,
      kind: 'audio',
      path: draft.path,
      mediaType,
      byteLength: measured.byteLength,
      sha256: measured.sha256,
      visibility: draft.visibility,
      ...(draft.license ? { license: draft.license } : {}),
    };
  });

  const pkg = ContentPackageV2Schema.parse({
    format: CONTENT_FORMAT,
    formatVersion: CONTENT_FORMAT_VERSION_V2,
    packageId: parsed.packageId,
    revision: parsed.revision,
    title: parsed.title,
    visibility: parsed.visibility,
    ...(parsed.license ? { license: parsed.license } : {}),
    items: parsed.items,
    assets,
  });

  if (options.public) {
    assertPublicContent(pkg);
  }

  const protectedPaths = [realSourcePath, ...assetRealPaths];
  assertBuildOutput(outputPath, protectedPaths, options.force === true);

  const serialized = `${JSON.stringify(pkg, null, 2)}\n`;
  const staged = path.join(
    path.dirname(outputPath),
    `.ankiniki-${randomUUID()}.tmp`
  );
  try {
    fs.writeFileSync(staged, serialized, { encoding: 'utf8', flag: 'wx' });
    if (options.force) {
      fs.renameSync(staged, outputPath);
    } else {
      fs.linkSync(staged, outputPath);
    }
  } finally {
    if (fs.existsSync(staged)) {
      fs.unlinkSync(staged);
    }
  }

  return {
    valid: true as const,
    formatVersion: pkg.formatVersion,
    packageId: pkg.packageId,
    revision: pkg.revision,
    visibility: pkg.visibility,
    itemCount: pkg.items.length,
    activityCount: pkg.items.reduce(
      (sum, item) => sum + item.activities.length,
      0
    ),
    assetCount: pkg.assets.length,
    outputPath,
    checkedForPublication: options.public === true,
  };
}
