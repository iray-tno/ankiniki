import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebContentBundleSchema } from '@ankiniki/shared';
import { exportContentWeb } from '../content-web';
import { createContentCommand } from '../commands/content';

const v2FixtureDir = fileURLToPath(
  new URL(
    '../../../../docs/examples/content/markdown-practice/',
    import.meta.url
  )
);
const v1FixtureDir = fileURLToPath(
  new URL('../../../../docs/examples/content/basic-practice/', import.meta.url)
);
const modifiedAt = '2026-10-15T12:00:00Z';

let root: string;
let sourceDir: string;
let manifest: string;
const previousExitCode = process.exitCode;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-web-export-test-'));
  sourceDir = path.join(root, 'source');
  fs.cpSync(v2FixtureDir, sourceDir, { recursive: true });
  manifest = path.join(sourceDir, 'content.json');
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('public Web bundle export (content export-web)', () => {
  it('exports matching-revision lesson.json, deterministic .apkg and verified audio assets', async () => {
    const out1 = path.join(root, 'web-out-1');
    const out2 = path.join(root, 'web-out-2');
    const summary = await exportContentWeb(manifest, out1, { modifiedAt });
    expect(summary).toMatchObject({
      valid: true,
      format: 'ankiniki-web-bundle',
      formatVersion: 1,
      packageId: 'ankiniki.example.markdown-practice',
      revision: 1,
      itemCount: 3,
      activityCount: 3,
      assetCount: 1,
      apkgPath: 'ankiniki.example.markdown-practice.apkg',
      checkedForPublication: true,
    });

    const bundle = WebContentBundleSchema.parse(
      JSON.parse(fs.readFileSync(path.join(out1, 'lesson.json'), 'utf8'))
    );
    expect(bundle.revision).toBe(bundle.content.revision);
    expect(bundle.apkg.path).toBe('ankiniki.example.markdown-practice.apkg');

    const apkgBytes = fs.readFileSync(path.join(out1, bundle.apkg.path));
    expect(apkgBytes.length).toBe(bundle.apkg.byteLength);
    expect(createHash('sha256').update(apkgBytes).digest('hex')).toBe(
      bundle.apkg.sha256
    );
    expect(fs.readFileSync(path.join(out1, 'audio', 'cue.wav'))).toEqual(
      fs.readFileSync(path.join(sourceDir, 'audio', 'cue.wav'))
    );

    await exportContentWeb(manifest, out2, { modifiedAt });
    expect(fs.readFileSync(path.join(out2, 'lesson.json'))).toEqual(
      fs.readFileSync(path.join(out1, 'lesson.json'))
    );
    expect(fs.readFileSync(path.join(out2, bundle.apkg.path))).toEqual(
      apkgBytes
    );
  });

  it('also supports v1 plain lessons', async () => {
    const v1Out = path.join(root, 'v1-web');
    const summary = await exportContentWeb(
      path.join(v1FixtureDir, 'content.json'),
      v1Out,
      { modifiedAt, apkgName: 'basic.apkg' }
    );
    expect(summary.itemCount).toBe(4);
    expect(summary.apkgPath).toBe('basic.apkg');
    const bundle = WebContentBundleSchema.parse(
      JSON.parse(fs.readFileSync(path.join(v1Out, 'lesson.json'), 'utf8'))
    );
    expect(bundle.content.formatVersion).toBe(1);
  });

  it('refuses private lessons and private assets before creating output', async () => {
    const privateOut = path.join(root, 'refused-private');
    const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    data.visibility = 'private';
    delete data.license;
    fs.writeFileSync(manifest, JSON.stringify(data));
    await expect(
      exportContentWeb(manifest, privateOut, { modifiedAt })
    ).rejects.toThrow('explicitly public');
    expect(fs.existsSync(privateOut)).toBe(false);

    const restored = JSON.parse(
      fs.readFileSync(path.join(v2FixtureDir, 'content.json'), 'utf8')
    );
    restored.assets[0].visibility = 'private';
    delete restored.assets[0].license;
    fs.writeFileSync(manifest, JSON.stringify(restored));
    await expect(
      exportContentWeb(manifest, privateOut, { modifiedAt })
    ).rejects.toThrow('Asset practice-cue');
    expect(fs.existsSync(privateOut)).toBe(false);
  });

  it('refuses overwriting source dir, unsafe apkg names, and existing files without --force', async () => {
    await expect(
      exportContentWeb(manifest, sourceDir, { modifiedAt })
    ).rejects.toThrow('separate from the lesson source');

    await expect(
      exportContentWeb(manifest, path.join(root, 'bad-name'), {
        modifiedAt,
        apkgName: 'collection.apkg',
      })
    ).rejects.toThrow('apkg-name');

    const out = path.join(root, 'existing-out');
    await exportContentWeb(manifest, out, { modifiedAt });
    await expect(
      exportContentWeb(manifest, out, { modifiedAt })
    ).rejects.toThrow('already exists');

    const replaced = await exportContentWeb(manifest, out, {
      modifiedAt,
      force: true,
    });
    expect(replaced.valid).toBe(true);
  });

  it('exposes CLI content export-web with JSON stdout and nonzero JSON failure', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = path.join(root, 'cli-web');
    const args = [
      'node',
      'content',
      'export-web',
      manifest,
      out,
      '--modified-at',
      modifiedAt,
      '--json',
    ];
    await createContentCommand().parseAsync(args);
    expect(process.exitCode).toBeUndefined();
    expect(JSON.parse(output.mock.calls[0][0]).format).toBe(
      'ankiniki-web-bundle'
    );

    await createContentCommand().parseAsync(args);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(errors.mock.calls[0][0]).valid).toBe(false);
  });
});
