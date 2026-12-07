import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  WEB_BUNDLE_FORMAT,
  WEB_BUNDLE_FORMAT_VERSION,
  WebContentBundleSchema,
  isPortableContentPath,
} from '@ankiniki/shared';
import { exportContentApkg, parseReleaseTime } from './content-apkg';
import { loadContentFile, readContentAsset } from './content-files';

export interface ContentWebExportOptions {
  modifiedAt: string;
  deck?: string;
  apkgName?: string;
  force?: boolean;
  json?: boolean;
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function assertInsideDirectory(root: string, target: string, label: string) {
  const relative = path.relative(root, target);
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`${label} resolves outside the output directory`);
  }
}

function validateApkgName(name: string): string {
  if (
    !isPortableContentPath(name) ||
    name.includes('/') ||
    !name.endsWith('.apkg') ||
    name.toLowerCase() === 'collection.apkg'
  ) {
    throw new Error(
      'apkg-name must be a single portable filename ending in .apkg, other than collection.apkg'
    );
  }
  return name;
}

function assertWritableTarget(
  targetPath: string,
  protectedPaths: string[],
  force: boolean
) {
  const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!stat) {
    return;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(
      `Output target must be a regular file, not a link or directory: ${targetPath}`
    );
  }
  const realTarget = fs.realpathSync(targetPath);
  if (protectedPaths.some(input => samePath(input, realTarget))) {
    throw new Error('Output cannot replace a lesson input');
  }
  if (!force) {
    throw new Error(
      `Output already exists (${path.basename(targetPath)}); choose another directory or use --force`
    );
  }
}

function writeAtomic(
  targetPath: string,
  data: Buffer | string,
  force: boolean
) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const staged = path.join(
    path.dirname(targetPath),
    `.ankiniki-${randomUUID()}.tmp`
  );
  try {
    fs.writeFileSync(staged, data, { flag: 'wx' });
    if (force) {
      fs.renameSync(staged, targetPath);
    } else {
      fs.linkSync(staged, targetPath);
    }
  } finally {
    if (fs.existsSync(staged)) {
      fs.unlinkSync(staged);
    }
  }
}

/**
 * Generates public static Web bundle data (`lesson.json`), a matching-revision
 * Anki `.apkg`, and verified public audio assets from one approved lesson.
 * Always enforces public declarations; never publishes private inputs.
 */
export async function exportContentWeb(
  filePath: string,
  outputDir: string,
  options: ContentWebExportOptions
) {
  parseReleaseTime(options.modifiedAt);
  const loaded = loadContentFile(filePath, { public: true });
  const { content } = loaded;
  if (content.visibility !== 'public' || !content.license) {
    throw new Error(
      'Package must be explicitly public with a license declaration'
    );
  }

  const apkgName = validateApkgName(
    options.apkgName ?? `${content.packageId}.apkg`
  );
  const resolvedOut = path.resolve(outputDir);
  const outStat = fs.lstatSync(resolvedOut, { throwIfNoEntry: false });
  if (outStat) {
    if (outStat.isSymbolicLink() || !outStat.isDirectory()) {
      throw new Error(
        'Output destination must be a directory, not a file or link'
      );
    }
    const realExisting = fs.realpathSync(resolvedOut);
    if (samePath(realExisting, loaded.root)) {
      throw new Error(
        'Output directory must be separate from the lesson source directory'
      );
    }
  }

  const protectedPaths = [loaded.manifestPath, ...loaded.assetPaths.values()];
  const force = options.force === true;
  const lessonJsonPath = path.join(resolvedOut, 'lesson.json');
  const apkgPath = path.join(resolvedOut, apkgName);
  const assetTargets = content.assets.map(asset => {
    const target = path.join(resolvedOut, ...asset.path.split('/'));
    assertInsideDirectory(resolvedOut, target, `Asset ${asset.assetId}`);
    return { asset, target };
  });

  if (outStat) {
    assertWritableTarget(lessonJsonPath, protectedPaths, force);
    assertWritableTarget(apkgPath, protectedPaths, force);
    for (const { target } of assetTargets) {
      assertWritableTarget(target, protectedPaths, force);
    }
  }

  // Read and verify all public audio asset bytes before creating any output.
  const assetBuffers = assetTargets.map(({ asset, target }) => ({
    asset,
    target,
    bytes: readContentAsset(loaded.root, asset),
  }));

  fs.mkdirSync(resolvedOut, { recursive: true });
  const realOutDir = fs.realpathSync(resolvedOut);
  if (samePath(realOutDir, loaded.root)) {
    throw new Error(
      'Output directory must be separate from the lesson source directory'
    );
  }

  const realApkgPath = path.join(realOutDir, apkgName);
  assertInsideDirectory(realOutDir, realApkgPath, 'APKG output');
  await exportContentApkg(loaded.manifestPath, realApkgPath, {
    modifiedAt: options.modifiedAt,
    deck: options.deck,
    public: true,
    force,
  });

  const apkgBytes = fs.readFileSync(realApkgPath);
  const apkgSha256 = createHash('sha256').update(apkgBytes).digest('hex');

  for (const { asset, bytes } of assetBuffers) {
    const target = path.join(realOutDir, ...asset.path.split('/'));
    assertInsideDirectory(realOutDir, target, `Asset ${asset.assetId}`);
    assertWritableTarget(target, protectedPaths, force);
    writeAtomic(target, bytes, force);
  }

  const bundle = WebContentBundleSchema.parse({
    format: WEB_BUNDLE_FORMAT,
    formatVersion: WEB_BUNDLE_FORMAT_VERSION,
    packageId: content.packageId,
    revision: content.revision,
    title: content.title,
    visibility: 'public',
    license: content.license,
    modifiedAt: options.modifiedAt,
    apkg: {
      path: apkgName,
      byteLength: apkgBytes.length,
      sha256: apkgSha256,
    },
    content,
  });

  const realLessonJsonPath = path.join(realOutDir, 'lesson.json');
  assertWritableTarget(realLessonJsonPath, protectedPaths, force);
  writeAtomic(
    realLessonJsonPath,
    `${JSON.stringify(bundle, null, 2)}\n`,
    force
  );

  return {
    valid: true as const,
    format: bundle.format,
    formatVersion: bundle.formatVersion,
    packageId: bundle.packageId,
    revision: bundle.revision,
    modifiedAt: bundle.modifiedAt,
    itemCount: content.items.length,
    activityCount: content.items.reduce(
      (sum, item) => sum + item.activities.length,
      0
    ),
    assetCount: content.assets.length,
    apkgPath: apkgName,
    apkgSha256,
    outputDir: realOutDir,
    checkedForPublication: true as const,
  };
}
