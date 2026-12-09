import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContentPackage } from '@ankiniki/shared';
import { createContentCommand, diffContentFiles } from '../commands/content';

const fixture: ContentPackage = JSON.parse(
  fs.readFileSync(
    fileURLToPath(
      new URL(
        '../../../../docs/examples/content/basic-practice/content.json',
        import.meta.url
      )
    ),
    'utf8'
  )
);
let root: string;
let oldPath: string;
let newPath: string;
const previousExitCode = process.exitCode;

function write(filePath: string, value: unknown) {
  fs.writeFileSync(
    filePath,
    typeof value === 'string' ? value : JSON.stringify(value)
  );
}

function revised(change: (content: ContentPackage) => void) {
  const content = structuredClone(fixture);
  change(content);
  write(newPath, content);
}

async function run(...args: string[]) {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  await createContentCommand().parseAsync([
    'node',
    'content',
    'diff',
    oldPath,
    newPath,
    ...args,
  ]);
  return {
    stdout: output.mock.calls.map(call => call[0]).join('\n'),
    stderr: errors.mock.calls.map(call => call[0]).join('\n'),
  };
}

beforeEach(() => {
  // Old manifests usually come from Git history without their audio files.
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-content-diff-'));
  oldPath = path.join(root, 'old.json');
  newPath = path.join(root, 'new.json');
  write(oldPath, fixture);
  write(newPath, fixture);
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('content diff files', () => {
  it('compares manifests without reading their audio files', () => {
    revised(content => {
      content.revision = 2;
      content.items[0].answer = 'changed';
    });
    expect(diffContentFiles(oldPath, newPath)).toMatchObject({
      contentChanged: true,
      passed: true,
      failOn: 'error',
      counts: { modified: 2, errors: 0, warnings: 0 },
    });
  });

  it('rejects an unknown --fail-on level', () => {
    expect(() => diffContentFiles(oldPath, newPath, { failOn: 'all' })).toThrow(
      '--fail-on must be one of error, warning, never'
    );
  });
});

describe('content diff command', () => {
  it('prints a human-readable report and exits 0 for a safe revision', async () => {
    revised(content => {
      content.revision = 2;
      content.items[0].answer = 'changed';
    });
    const { stdout } = await run();
    expect(stdout).toBe(
      [
        `${fixture.packageId}: revision 1 -> 2`,
        'Changes:',
        `  ~ package ${fixture.packageId}: revision`,
        '  ~ item binary-search-order: answer',
        'Passed (--fail-on error): 0 errors, 0 warnings',
      ].join('\n')
    );
    expect(process.exitCode).toBeUndefined();
  });

  it('exits 2 with a JSON report when the revision was not bumped', async () => {
    revised(content => {
      content.items[0].answer = 'PRIVATE ANSWER TEXT';
    });
    const { stdout, stderr } = await run('--json');
    const report = JSON.parse(stdout);
    expect(report.passed).toBe(false);
    expect(report.findings.map((f: { code: string }) => f.code)).toEqual([
      'revision-not-incremented',
    ]);
    expect(stdout).not.toContain('PRIVATE ANSWER TEXT');
    expect(stdout).not.toContain(root);
    expect(stderr).toBe('');
    expect(process.exitCode).toBe(2);
  });

  it('applies --fail-on to warnings', async () => {
    revised(content => {
      content.revision = 2;
      content.items.pop();
    });
    await run();
    expect(process.exitCode).toBeUndefined();
    const { stdout } = await run('--fail-on', 'warning');
    expect(stdout).toContain('warning item-removed');
    expect(process.exitCode).toBe(2);
  });

  it('can report without failing', async () => {
    revised(content => {
      content.packageId = 'renamed';
    });
    const { stdout } = await run('--fail-on', 'never');
    expect(stdout).toContain('error package-id-changed');
    expect(stdout).toContain('Passed (--fail-on never)');
    expect(process.exitCode).toBeUndefined();
  });

  it('checks publication declarations of the new manifest with --public', async () => {
    revised(content => {
      content.revision = 2;
      content.assets[0].visibility = 'private';
    });
    const { stdout } = await run('--public', '--json');
    expect(
      JSON.parse(stdout).findings.map((f: { code: string }) => f.code)
    ).toEqual(['not-public', 'visibility-narrowed']);
    expect(process.exitCode).toBe(2);
  });

  it.each([
    ['malformed', '{', 'New manifest:'],
    ['invalid', { ...fixture, formatVersion: 3 }, 'New manifest: Invalid'],
  ])('returns exit code 1 for %s input', async (_mode, value, expected) => {
    write(newPath, value);
    const { stdout, stderr } = await run('--json');
    expect(stdout).toBe('');
    const error = JSON.parse(stderr);
    expect(error.valid).toBe(false);
    expect(error.error).toContain(expected);
    expect(process.exitCode).toBe(1);
  });

  it('returns exit code 1 for a missing old manifest', async () => {
    fs.unlinkSync(oldPath);
    const { stderr } = await run();
    expect(stderr).toContain('Old manifest:');
    expect(process.exitCode).toBe(1);
  });
});
