import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  contentDiffFails,
  diffContentPackages,
  type ContentDiffResult,
} from '../content-diff';
import {
  AnyContentPackageSchema,
  type ContentPackage,
  type ContentPackageV2,
} from '../content-package';

const read = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../docs/examples/content/${name}/content.json`,
        import.meta.url
      ),
      'utf8'
    )
  );
const basic: ContentPackage = read('basic-practice');
const fixture = () => structuredClone(basic);
const parse = (value: unknown) => AnyContentPackageSchema.parse(value);
const diff = (
  before: unknown,
  after: unknown,
  options?: Parameters<typeof diffContentPackages>[2]
) => diffContentPackages(parse(before), parse(after), options);
const codes = (result: ContentDiffResult) =>
  result.findings.map(finding => `${finding.severity}:${finding.code}`);

describe('content diff', () => {
  it('reports nothing for identical manifests', () => {
    const result = diff(fixture(), fixture());
    expect(result).toEqual({
      old: { packageId: basic.packageId, revision: 1 },
      new: { packageId: basic.packageId, revision: 1 },
      contentChanged: false,
      changes: [],
      findings: [],
      counts: { added: 0, removed: 0, modified: 0, errors: 0, warnings: 0 },
    });
    expect(contentDiffFails(result, 'warning')).toBe(false);
  });

  it('accepts identity-preserving edits with an incremented revision', () => {
    const after = fixture();
    after.revision = 2;
    after.items[0].answer = 'updated answer';
    after.items[1].sourceUrl = 'https://example.com/search';
    after.items[3].activities[0] = {
      ...after.items[3].activities[0],
      responseSeconds: 5,
    } as (typeof after.items)[number]['activities'][number];
    const result = diff(fixture(), after);
    expect(result.contentChanged).toBe(true);
    expect(result.changes).toEqual([
      {
        scope: 'package',
        key: basic.packageId,
        change: 'modified',
        fields: ['revision'],
      },
      {
        scope: 'item',
        key: 'binary-search-complexity',
        change: 'modified',
        fields: ['sourceUrl'],
      },
      {
        scope: 'item',
        key: 'binary-search-order',
        change: 'modified',
        fields: ['answer'],
      },
      {
        scope: 'activity',
        key: 'english-greeting/spoken-response',
        change: 'modified',
        fields: ['responseSeconds'],
      },
    ]);
    expect(result.findings).toEqual([]);
    expect(contentDiffFails(result)).toBe(false);
  });

  it('requires a revision bump for content and asset changes', () => {
    const after = fixture();
    after.items[2].explanation = 'changed';
    after.assets[0].sha256 = 'a'.repeat(64);
    const result = diff(fixture(), after);
    expect(codes(result)).toEqual(['error:revision-not-incremented']);
    expect(result.changes.map(change => change.fields)).toEqual([
      ['explanation'],
      ['sha256'],
    ]);
    expect(contentDiffFails(result)).toBe(true);
    expect(contentDiffFails(result, 'never')).toBe(false);
  });

  it('does not treat a revision-only bump or asset move as content', () => {
    const after = fixture();
    after.revision = 2;
    after.assets[0].path = 'audio/moved/cue.wav';
    const result = diff(fixture(), after);
    expect(result.contentChanged).toBe(false);
    expect(result.findings).toEqual([]);

    const moved = fixture();
    moved.assets[0].path = 'audio/moved/cue.wav';
    expect(diff(fixture(), moved).findings).toEqual([]);
  });

  it('treats an unchanged v1 plain text upgraded to v2 as the same content', () => {
    const v2: ContentPackageV2 = {
      ...fixture(),
      formatVersion: 2,
      items: fixture().items.map(item => ({
        ...item,
        prompt: { format: 'plain', text: item.prompt },
        answer: { format: 'plain', text: item.answer },
        explanation: item.explanation
          ? { format: 'plain', text: item.explanation }
          : undefined,
      })),
    };
    const result = diff(fixture(), v2);
    expect(result.contentChanged).toBe(false);
    expect(result.changes).toEqual([
      {
        scope: 'package',
        key: basic.packageId,
        change: 'modified',
        fields: ['formatVersion'],
      },
    ]);

    v2.items[0].answer = { format: 'markdown', text: v2.items[0].answer.text };
    expect(codes(diff(fixture(), v2))).toEqual([
      'error:revision-not-incremented',
    ]);
  });

  it('flags a decreased revision', () => {
    const before = fixture();
    before.revision = 3;
    const after = fixture();
    after.revision = 2;
    after.title = 'changed';
    expect(codes(diff(before, after))).toEqual(['error:revision-decreased']);
  });

  it('flags a changed packageId as breaking GUID continuity', () => {
    const after = fixture();
    after.packageId = 'ankiniki.example.renamed';
    after.revision = 2;
    const result = diff(fixture(), after);
    expect(codes(result)).toEqual(['error:package-id-changed']);
    expect(result.changes[0].fields).toEqual(['packageId', 'revision']);
  });

  it('detects item and activity renames separately from removals', () => {
    const after = fixture();
    after.revision = 2;
    after.items[0].itemId = 'binary-search-sorted';
    after.items[3].activities[0].activityId = 'spoken';
    after.items.splice(2, 1);
    const result = diff(fixture(), after);
    expect(result.findings).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'activity-renamed',
        key: 'english-greeting/spoken-response',
        renamedTo: 'english-greeting/spoken',
      }),
      expect.objectContaining({
        severity: 'error',
        code: 'item-renamed',
        key: 'binary-search-order',
        renamedTo: 'binary-search-sorted',
      }),
      expect.objectContaining({
        severity: 'warning',
        code: 'item-removed',
        key: 'stack-order',
      }),
    ]);
    expect(
      result.changes
        .filter(change => change.change !== 'modified')
        .map(change => `${change.change} ${change.scope} ${change.key}`)
    ).toEqual([
      'removed item binary-search-order',
      'added item binary-search-sorted',
      'removed item stack-order',
      'removed activity binary-search-order/recall',
      'added activity binary-search-sorted/recall',
      'added activity english-greeting/spoken',
      'removed activity english-greeting/spoken-response',
      'removed activity stack-order/recall',
    ]);
    expect(result.counts).toMatchObject({ errors: 2, warnings: 1 });
  });

  it('reports a changed activity removal as a warning, not a rename', () => {
    const after = fixture();
    after.revision = 2;
    after.items[3].activities[0] = {
      activityId: 'recall',
      kind: 'recall',
    };
    const result = diff(fixture(), after);
    expect(codes(result)).toEqual(['warning:activity-removed']);
    expect(contentDiffFails(result)).toBe(false);
    expect(contentDiffFails(result, 'warning')).toBe(true);
  });

  it('warns about visibility and license changes and checks --public', () => {
    const after = fixture();
    after.revision = 2;
    after.visibility = 'private';
    after.assets[0].license = 'CC-BY-4.0';
    const result = diff(fixture(), after, { public: true });
    expect(codes(result)).toEqual([
      'error:not-public',
      'warning:license-changed',
      'warning:visibility-narrowed',
    ]);
    expect(result.findings[1].key).toBe('practice-cue');

    const widened = diff(after, fixture());
    expect(codes(widened)).toContain('warning:visibility-widened');
  });

  it('reports added and removed assets', () => {
    const before = fixture();
    before.assets.push({ ...before.assets[0], assetId: 'old', path: 'a.wav' });
    const after = fixture();
    after.revision = 2;
    after.assets.push({ ...after.assets[0], assetId: 'new', path: 'b.wav' });
    expect(
      diff(before, after)
        .changes.filter(change => change.scope === 'asset')
        .map(change => `${change.change} ${change.key}`)
    ).toEqual(['added new', 'removed old']);
  });

  it('produces deterministic output that excludes lesson text', () => {
    const after = fixture();
    after.items.reverse();
    after.items[0].prompt = 'SECRET PROMPT';
    const first = JSON.stringify(diff(fixture(), after));
    expect(JSON.stringify(diff(fixture(), after))).toBe(first);
    expect(first).not.toContain('SECRET');
    expect(first).not.toContain(basic.items[0].answer);
  });
});
