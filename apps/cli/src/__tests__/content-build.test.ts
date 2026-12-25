import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import JSZip from 'jszip';
import { AnyContentPackageSchema } from '@ankiniki/shared';
import { buildContentFromMarkdown } from '../content-build';
import { validateContentFile } from '../content-files';
import { exportContentApkg } from '../content-apkg';
import { createContentCommand } from '../commands/content';

const fixtureDir = fileURLToPath(
  new URL(
    '../../../../docs/examples/content/markdown-practice/',
    import.meta.url
  )
);
const v1FixtureDir = fileURLToPath(
  new URL('../../../../docs/examples/content/basic-practice/', import.meta.url)
);
const release = { modifiedAt: '2026-10-15T12:00:00Z', public: true };

let root: string;
let sourceMd: string;
let compiledJson: string;
const previousExitCode = process.exitCode;

async function readApkgNotes(apkgPath: string) {
  const zip = await JSZip.loadAsync(fs.readFileSync(apkgPath));
  const db = new DatabaseSync(':memory:');
  try {
    db.deserialize(await zip.file('collection.anki2')!.async('uint8array'));
    return {
      notes: db
        .prepare('SELECT id,guid,mid,mod,flds,sfld FROM notes ORDER BY id')
        .all(),
      col: db.prepare('SELECT models FROM col').get()!,
      media: JSON.parse(await zip.file('media')!.async('string')),
    };
  } finally {
    db.close();
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-md-build-test-'));
  fs.mkdirSync(path.join(root, 'audio'));
  fs.copyFileSync(
    path.join(fixtureDir, 'audio', 'cue.wav'),
    path.join(root, 'audio', 'cue.wav')
  );
  sourceMd = path.join(root, 'lesson.md');
  compiledJson = path.join(root, 'content.json');
  fs.copyFileSync(path.join(fixtureDir, 'lesson.md'), sourceMd);
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Markdown content build and v2 APKG export', () => {
  it('compiles lesson.md into a validated v2 manifest with resolved audio hashes', () => {
    const summary = buildContentFromMarkdown(sourceMd, compiledJson, {
      public: true,
    });
    expect(summary).toMatchObject({
      valid: true,
      formatVersion: 2,
      packageId: 'ankiniki.example.markdown-practice',
      revision: 1,
      visibility: 'public',
      itemCount: 3,
      activityCount: 3,
      assetCount: 1,
      checkedForPublication: true,
    });
    const parsed = AnyContentPackageSchema.parse(
      JSON.parse(fs.readFileSync(compiledJson, 'utf8'))
    );
    expect(parsed.formatVersion).toBe(2);
    expect(parsed.assets[0].byteLength).toBe(16044);
    expect(validateContentFile(compiledJson, { public: true }).valid).toBe(
      true
    );
  });

  it('compiles a lesson of sentences to say into cards with a voice', async () => {
    const speaking = fileURLToPath(
      new URL('../../../../docs/examples/content/speaking/', import.meta.url)
    );
    buildContentFromMarkdown(path.join(speaking, 'lesson.md'), compiledJson, {
      public: true,
    });
    expect(JSON.parse(fs.readFileSync(compiledJson, 'utf8'))).toEqual(
      JSON.parse(fs.readFileSync(path.join(speaking, 'content.json'), 'utf8'))
    );
    // Next to another kind of practice, so that there are two note types.
    const content = JSON.parse(fs.readFileSync(compiledJson, 'utf8'));
    content.items[2].activities.push({ activityId: 'read', kind: 'recall' });
    fs.writeFileSync(compiledJson, JSON.stringify(content));
    const apkgPath = path.join(root, 'speaking.apkg');
    await exportContentApkg(compiledJson, apkgPath, release);
    const { notes, col } = await readApkgNotes(apkgPath);
    const models = JSON.parse(String(col.models));
    const model = (n: number) => models[String(notes[n].mid)];
    expect(notes).toHaveLength(4);
    expect(model(0).name).toBe('Ankiniki Speak v1 (en_US)');
    expect(model(0).tmpls[0].afmt).toContain('{{tts en_US:Answer}}');
    expect(model(2)).toEqual(model(0));
    expect(model(3).name).toBe('Ankiniki Content v1');
    const fields = String(notes[2].flds).split('\x1f');
    expect(fields).toHaveLength(model(0).flds.length);
    expect(fields[2]).toContain('I ran into an unexpected problem.');
  });

  it('produces reproducible output and renders Markdown and plain items safely in APKG', async () => {
    const secondJson = path.join(root, 'copy.json');
    buildContentFromMarkdown(sourceMd, compiledJson, { public: true });
    buildContentFromMarkdown(sourceMd, secondJson, { public: true });
    expect(fs.readFileSync(secondJson)).toEqual(fs.readFileSync(compiledJson));

    const apkgPath = path.join(root, 'markdown.apkg');
    const exported = await exportContentApkg(compiledJson, apkgPath, release);
    expect(exported.noteCount).toBe(3);
    expect(exported.mediaCount).toBe(1);

    const apkg = await readApkgNotes(apkgPath);
    expect(apkg.notes).toHaveLength(3);

    const firstFields = String(apkg.notes[0].flds).split('\x1f');
    expect(firstFields[0]).toBe(
      'ankiniki.example.markdown-practice/binary-search-midpoint/recall'
    );
    expect(firstFields[1]).toContain('<div class="content-rich">');
    expect(firstFields[1]).toContain('<code class="language-ts">');
    expect(firstFields[2]).toContain('<strong>');
    expect(firstFields[2]).toContain('<ul><li>');
    expect(firstFields[2]).toContain('<em>境界値テスト</em>');
    expect(firstFields[2]).toContain(
      '<a href="https://example.org/ankiniki/binary-search">Binary search notes</a>'
    );

    const secondFields = String(apkg.notes[1].flds).split('\x1f');
    expect(secondFields[1]).toContain('&lt;script&gt;');
    expect(secondFields[1]).toContain(
      'console.log(&#39;literal example&#39;);'
    );
    expect(secondFields[1]).toContain('&#91;sound:example.wav&#93;');
    expect(secondFields[1]).not.toContain('[sound:example.wav]');
    expect(secondFields[2]).toContain('<ol><li>');

    const thirdFields = String(apkg.notes[2].flds).split('\x1f');
    expect(thirdFields[1]).toContain('<pre class="content-text">');
    expect(thirdFields[1]).toContain('**plain text**');
    expect(thirdFields[1]).toContain(`[sound:${apkg.media['0']}]`);
  });

  it('keeps identical Anki GUIDs and model when revising a v1 plain lesson to v2 Markdown', async () => {
    const v1Manifest = path.join(root, 'v1.json');
    fs.copyFileSync(path.join(v1FixtureDir, 'content.json'), v1Manifest);
    const v1Apkg = path.join(root, 'v1.apkg');
    await exportContentApkg(v1Manifest, v1Apkg, {
      ...release,
      modifiedAt: '2026-10-14T12:00:00Z',
    });

    const v2Source = path.join(root, 'upgraded.md');
    fs.writeFileSync(
      v2Source,
      `---
packageId: ankiniki.example.basic-practice
revision: 2
title: 技術の一問一答と音声応答の例
visibility: public
license: MIT
assets:
  - assetId: practice-cue
    path: audio/cue.wav
    visibility: public
    license: MIT
---

## item: binary-search-complexity

\`\`\`meta
activities:
  - activityId: recall
    kind: recall
\`\`\`

### Prompt

要素数 \`n\` の整列済み配列を二分探索するとき、最悪比較回数のオーダーは何ですか？

### Answer

**\`O(log n)\`** です。

## item: binary-search-order

\`\`\`meta
activities:
  - activityId: recall
    kind: recall
\`\`\`

### Prompt

二分探索を使う前提は？

### Answer

整列済みであること。

## item: stack-order

\`\`\`meta
activities:
  - activityId: recall
    kind: recall
\`\`\`

### Prompt

スタックの取り出し順は？

### Answer

LIFO（後入れ先出し）。

## item: english-greeting

\`\`\`meta
bodyFormat: plain
activities:
  - activityId: spoken-response
    kind: audio-response
    promptAudioId: practice-cue
    responseSeconds: 3
\`\`\`

### Prompt

合図のあとに、英語で朝の挨拶を声に出してください。

### Answer

Good morning.
`
    );
    const v2Manifest = path.join(root, 'v2.json');
    buildContentFromMarkdown(v2Source, v2Manifest, { public: true });
    const v2Apkg = path.join(root, 'v2.apkg');
    await exportContentApkg(v2Manifest, v2Apkg, release);

    const before = await readApkgNotes(v1Apkg);
    const after = await readApkgNotes(v2Apkg);
    const byKey = (notes: typeof before.notes) =>
      Object.fromEntries(
        notes.map(note => [String(note.flds).split('\x1f')[0], note.guid])
      );
    expect(byKey(after.notes)).toEqual(byKey(before.notes));
    expect(after.col.models).toBe(before.col.models);
  });

  it('refuses private input in --public mode, missing assets, symlinks outside root and unsafe outputs', () => {
    const privateMd = path.join(root, 'private.md');
    fs.writeFileSync(
      privateMd,
      fs
        .readFileSync(sourceMd, 'utf8')
        .replace('visibility: public\nlicense: MIT', 'visibility: private')
    );
    expect(() =>
      buildContentFromMarkdown(privateMd, compiledJson, { public: true })
    ).toThrow('explicitly public');
    expect(fs.existsSync(compiledJson)).toBe(false);
    expect(
      buildContentFromMarkdown(privateMd, compiledJson, { public: false })
        .checkedForPublication
    ).toBe(false);

    expect(() =>
      buildContentFromMarkdown(sourceMd, compiledJson, { public: true })
    ).toThrow('already exists');

    fs.unlinkSync(path.join(root, 'audio', 'cue.wav'));
    expect(() =>
      buildContentFromMarkdown(sourceMd, compiledJson, {
        public: true,
        force: true,
      })
    ).toThrow('lesson.md:');

    const outside = path.join(root, 'outside');
    const packageRoot = path.join(root, 'package');
    fs.mkdirSync(outside);
    fs.mkdirSync(packageRoot);
    fs.copyFileSync(
      path.join(fixtureDir, 'audio', 'cue.wav'),
      path.join(outside, 'cue.wav')
    );
    fs.copyFileSync(sourceMd, path.join(packageRoot, 'lesson.md'));
    fs.symlinkSync(
      outside,
      path.join(packageRoot, 'audio'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    expect(() =>
      buildContentFromMarkdown(
        path.join(packageRoot, 'lesson.md'),
        path.join(packageRoot, 'content.json'),
        {
          public: true,
          force: true,
        }
      )
    ).toThrow('outside the package directory');

    expect(() =>
      buildContentFromMarkdown(sourceMd, path.join(root, 'out.txt'), {
        public: true,
      })
    ).toThrow('.json');
  });

  it('runs cleanly via CLI content build with JSON output and nonzero exit on failure', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const args = [
      'node',
      'content',
      'build',
      sourceMd,
      compiledJson,
      '--public',
      '--json',
    ];
    await createContentCommand().parseAsync(args);
    expect(process.exitCode).toBeUndefined();
    expect(JSON.parse(output.mock.calls[0][0]).formatVersion).toBe(2);

    await createContentCommand().parseAsync(args);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(errors.mock.calls[0][0]).valid).toBe(false);
  });
});
