import fs from 'node:fs';
import path from 'node:path';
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
import { assertLessonOutput, writeLessonOutput } from './content-output';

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

/** Compiles a Markdown lesson in memory, with its audio files measured. */
export function compileLesson(
  sourcePath: string,
  options: ContentValidationOptions = {}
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

  const assetPaths = new Map<string, string>();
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
    assetPaths.set(draft.assetId, measured.assetPath);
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

  return {
    content: pkg,
    sourcePath: realSourcePath,
    root: sourceRoot,
    assetPaths,
  };
}

export function buildContentFromMarkdown(
  sourcePath: string,
  output: string,
  options: ContentBuildOptions = {}
) {
  const outputPath = path.resolve(output);
  if (path.extname(outputPath).toLowerCase() !== '.json') {
    throw new Error('Choose a compiled manifest filename ending in .json');
  }
  const lesson = compileLesson(sourcePath, options);
  const pkg = lesson.content;
  const inputs = [lesson.sourcePath, ...lesson.assetPaths.values()];
  assertLessonOutput(outputPath, inputs, options.force === true);
  const outputDir = fs.realpathSync(path.dirname(outputPath));
  if (pkg.assets.length > 0 && !samePath(outputDir, lesson.root)) {
    throw new Error(
      'Lessons with local audio assets must be built into the same directory as the source Markdown so relative asset paths remain valid'
    );
  }
  writeLessonOutput(
    outputPath,
    `${JSON.stringify(pkg, null, 2)}\n`,
    options.force === true
  );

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
