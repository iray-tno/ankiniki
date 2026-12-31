import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const scratch = path.join(repo, 'temp');
fs.mkdirSync(scratch, { recursive: true });
const workspace = fs.mkdtempSync(path.join(scratch, 'content-apkg-smoke-'));
const input = path.join(workspace, 'input');
const manifest = path.join(input, 'content.json');
const mdInput = path.join(workspace, 'md-input');
const mdSource = path.join(mdInput, 'lesson.md');
const mdManifest = path.join(mdInput, 'content.json');
const release = ['--modified-at', '2026-10-14T12:00:00Z', '--public', '--json'];
function runCli(args, expected) {
  const result = spawnSync(
    process.execPath,
    [path.join(repo, 'apps/cli/dist/index.js'), 'content', ...args],
    {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
      env: {
        ...process.env,
        ANKINIKI_CONFIG_PATH: path.join(workspace, 'config.json'),
      },
    }
  );
  assert.equal(result.status, expected, result.error?.message ?? result.stderr);
  if (expected === 0 || expected === 2) {
    // `content diff` reports blocking findings on stdout with exit code 2.
    return JSON.parse(result.stdout);
  }
  assert.equal(result.stdout, '');
  assert.equal(JSON.parse(result.stderr).valid, false);
}
function run(output, expected) {
  return runCli(['export', manifest, output, ...release], expected);
}
try {
  fs.cpSync(path.join(repo, 'docs/examples/content/basic-practice'), input, {
    recursive: true,
  });
  const first = path.join(workspace, 'lesson.apkg');
  const second = path.join(workspace, 'copy.apkg');
  const summary = run(first, 0);
  assert.equal(summary.noteCount, 4);
  assert.equal(summary.mediaCount, 1);
  run(second, 0);
  const bytes = fs.readFileSync(first);
  assert.deepEqual(fs.readFileSync(second), bytes);
  run(first, 1);
  assert.deepEqual(fs.readFileSync(first), bytes);
  const content = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  content.visibility = 'private';
  fs.writeFileSync(manifest, JSON.stringify(content));
  const refused = path.join(workspace, 'refused.apkg');
  run(refused, 1);
  assert.equal(fs.existsSync(refused), false);

  fs.cpSync(
    path.join(repo, 'docs/examples/content/markdown-practice'),
    mdInput,
    { recursive: true }
  );
  fs.rmSync(mdManifest, { force: true });
  const built = runCli(
    ['build', mdSource, mdManifest, '--public', '--json'],
    0
  );
  assert.equal(built.formatVersion, 2);
  assert.equal(built.itemCount, 3);
  assert.equal(built.assetCount, 1);
  const validated = runCli(['validate', mdManifest, '--public', '--json'], 0);
  assert.equal(validated.valid, true);
  const mdApkg = path.join(workspace, 'markdown.apkg');
  const mdExport = runCli(['export', mdManifest, mdApkg, ...release], 0);
  assert.equal(mdExport.noteCount, 3);
  assert.equal(mdExport.mediaCount, 1);

  const webOut = path.join(workspace, 'web-bundle');
  const webExport = runCli(
    [
      'export-web',
      mdManifest,
      webOut,
      '--modified-at',
      '2026-10-14T12:00:00Z',
      '--json',
    ],
    0
  );
  assert.equal(webExport.format, 'ankiniki-web-bundle');
  assert.equal(webExport.revision, 1);
  const webLesson = JSON.parse(
    fs.readFileSync(path.join(webOut, 'lesson.json'), 'utf8')
  );
  assert.equal(webLesson.revision, webLesson.content.revision);
  assert.deepEqual(
    fs.readFileSync(path.join(webOut, webLesson.apkg.path)),
    fs.readFileSync(mdApkg)
  );
  const privateWebOut = path.join(workspace, 'web-refused');
  runCli(
    [
      'export-web',
      manifest,
      privateWebOut,
      '--modified-at',
      '2026-10-14T12:00:00Z',
      '--json',
    ],
    1
  );
  assert.equal(fs.existsSync(privateWebOut), false);

  const released = path.join(
    repo,
    'docs/examples/content/basic-practice/content.json'
  );
  const same = runCli(['diff', released, released, '--json'], 0);
  assert.equal(same.passed, true);
  assert.equal(same.changes.length, 0);
  const unsafe = runCli(['diff', released, manifest, '--json'], 2);
  assert.deepEqual(
    unsafe.findings.map(finding => finding.code),
    ['revision-not-incremented', 'visibility-narrowed']
  );
  runCli(['diff', released, path.join(workspace, 'missing.json'), '--json'], 1);
  // The decoder has to work from the bundled CLI, not only from source.
  const tones = path.join(
    repo,
    'apps/cli/src/__tests__/audio/tones-22k-mono.mp3'
  );
  const clips = path.join(workspace, 'clips');
  const split = ['split-audio', tones, clips, '--clips', '1+2,3', '--json'];
  assert.equal(runCli([...split, '--preview'], 0).parts.length, 3);
  assert.ok(!fs.existsSync(clips));
  assert.equal(runCli(split, 0).clips.length, 2);
  assert.equal(fs.readdirSync(clips).length, 2);
  runCli(split, 1);
  // A stand-in for the speech package: the real one is 300 MB and a model.
  const speechDir = path.join(workspace, 'speech');
  const draft = [
    'draft-audio',
    clips,
    '--package-id',
    'smoke.draft',
    '--speech-dir',
    speechDir,
    '--json',
  ];
  runCli(draft, 1);
  const speechPackage = path.join(
    speechDir,
    'node_modules/@huggingface/transformers'
  );
  fs.mkdirSync(speechPackage, { recursive: true });
  fs.writeFileSync(
    path.join(speechPackage, 'index.js'),
    `exports.env = {};
exports.pipeline = async () => async samples => ({ text: ' Heard ' + samples.length });`
  );
  assert.equal(runCli(draft, 0).items, 1);
  const drafted = path.join(clips, 'lesson.md');
  assert.match(fs.readFileSync(drafted, 'utf8'), /### Answer\n\nHeard \d+\n/);
  runCli(draft, 1);
  const draftZip = path.join(workspace, 'draft.zip');
  assert.equal(
    runCli(['export', drafted, draftZip, '--json'], 0).mediaCount,
    2
  );
  console.log(
    'CLI lesson build, validation, diff, APKG/Web export, reproducibility, overwrite refusal, private publication refusal, audio splitting and drafting passed.'
  );
} finally {
  const relative = path.relative(scratch, workspace);
  assert.ok(
    relative.startsWith('content-apkg-smoke-') && !relative.includes(path.sep)
  );
  fs.rmSync(workspace, { recursive: true, force: true });
}
