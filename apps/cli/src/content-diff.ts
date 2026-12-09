import {
  contentDiffFails,
  diffContentPackages,
  type ContentDiffFailOn,
  type ContentDiffResult,
} from '@ankiniki/shared';
import { parseContentManifest } from './content-files';

export interface ContentDiffCommandOptions {
  public?: boolean;
  failOn?: string;
  json?: boolean;
}

const FAIL_ON: ContentDiffFailOn[] = ['error', 'warning', 'never'];

export function parseFailOn(value: string | undefined): ContentDiffFailOn {
  const failOn = value ?? 'error';
  if (!FAIL_ON.includes(failOn as ContentDiffFailOn)) {
    throw new Error(`--fail-on must be one of ${FAIL_ON.join(', ')}`);
  }
  return failOn as ContentDiffFailOn;
}

export function diffContentFiles(
  oldPath: string,
  newPath: string,
  options: ContentDiffCommandOptions = {}
): ContentDiffResult & { failOn: ContentDiffFailOn; passed: boolean } {
  const failOn = parseFailOn(options.failOn);
  const read = (label: string, filePath: string) => {
    try {
      return parseContentManifest(filePath).content;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${label} manifest: ${message}`);
    }
  };
  const result = diffContentPackages(
    read('Old', oldPath),
    read('New', newPath),
    { public: options.public }
  );
  return { ...result, failOn, passed: !contentDiffFails(result, failOn) };
}

const MARK = { added: '+', removed: '-', modified: '~' } as const;

export function formatContentDiff(
  result: ReturnType<typeof diffContentFiles>
): string {
  const lines = [
    result.old.packageId === result.new.packageId
      ? `${result.old.packageId}: revision ${result.old.revision} -> ${result.new.revision}`
      : `${result.old.packageId} (revision ${result.old.revision}) -> ${result.new.packageId} (revision ${result.new.revision})`,
  ];
  if (result.changes.length === 0) {
    lines.push('No changes.');
  } else {
    lines.push('Changes:');
    for (const change of result.changes) {
      lines.push(
        `  ${MARK[change.change]} ${change.scope} ${change.key}${
          change.fields ? `: ${change.fields.join(', ')}` : ''
        }`
      );
    }
  }
  if (result.findings.length > 0) {
    lines.push('Findings:');
    for (const finding of result.findings) {
      lines.push(`  ${finding.severity} ${finding.code}: ${finding.message}`);
    }
  }
  const { errors, warnings } = result.counts;
  lines.push(
    `${result.passed ? 'Passed' : 'Failed'} (--fail-on ${result.failOn}): ${errors} errors, ${warnings} warnings`
  );
  return lines.join('\n');
}
