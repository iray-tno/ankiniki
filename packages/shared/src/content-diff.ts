import {
  assertPublicContent,
  normalizeContentText,
  type AnyContentItem,
  type AnyContentPackage,
  type ContentActivity,
} from './content-package';

export type ContentDiffScope = 'package' | 'item' | 'activity' | 'asset';
export type ContentDiffChangeKind = 'added' | 'removed' | 'modified';
export type ContentDiffSeverity = 'error' | 'warning';
export type ContentDiffFailOn = 'error' | 'warning' | 'never';

/** A structural change keyed by stable identity; never contains lesson text. */
export interface ContentDiffChange {
  scope: ContentDiffScope;
  /** `packageId`, `itemId`, `itemId/activityId` or `assetId` of the old side. */
  key: string;
  change: ContentDiffChangeKind;
  /** Changed field names for `modified` entries. */
  fields?: string[];
}

export type ContentDiffFindingCode =
  | 'package-id-changed'
  | 'revision-decreased'
  | 'revision-not-incremented'
  | 'item-renamed'
  | 'item-removed'
  | 'activity-renamed'
  | 'activity-removed'
  | 'visibility-narrowed'
  | 'visibility-widened'
  | 'license-changed'
  | 'not-public';

export interface ContentDiffFinding {
  severity: ContentDiffSeverity;
  code: ContentDiffFindingCode;
  message: string;
  /** Identity the finding refers to, when it concerns one item, activity or asset. */
  key?: string;
  /** New identity for rename findings. */
  renamedTo?: string;
}

export interface ContentDiffOptions {
  /** Also require the new manifest to be publishable (`not-public` errors). */
  public?: boolean;
}

export interface ContentDiffResult {
  old: { packageId: string; revision: number };
  new: { packageId: string; revision: number };
  /** True when a change other than `revision`, `formatVersion` or asset paths exists. */
  contentChanged: boolean;
  changes: ContentDiffChange[];
  findings: ContentDiffFinding[];
  counts: {
    added: number;
    removed: number;
    modified: number;
    errors: number;
    warnings: number;
  };
}

// Changes that do not alter generated notes or Web data identity by themselves.
const NON_CONTENT_FIELDS = new Set(['revision', 'formatVersion', 'path']);
const SCOPE_ORDER: ContentDiffScope[] = [
  'package',
  'item',
  'activity',
  'asset',
];

type Asset = AnyContentPackage['assets'][number];

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[]
): string[] {
  return fields.filter(field => !same(before[field], after[field]));
}

function itemValues(item: AnyContentItem): Record<string, unknown> {
  return {
    prompt: normalizeContentText(item.prompt),
    answer: normalizeContentText(item.answer),
    explanation:
      item.explanation === undefined
        ? undefined
        : normalizeContentText(item.explanation),
    sourceUrl: item.sourceUrl,
  };
}

const ITEM_FIELDS = ['prompt', 'answer', 'explanation', 'sourceUrl'] as const;
const ACTIVITY_FIELDS = [
  'kind',
  'promptAudioId',
  'answerAudioId',
  'lang',
  'responseSeconds',
] as const;
const ASSET_FIELDS = [
  'path',
  'mediaType',
  'byteLength',
  'sha256',
  'visibility',
  'license',
] as const;
const PACKAGE_FIELDS = [
  'packageId',
  'formatVersion',
  'revision',
  'title',
  'visibility',
  'license',
] as const;

function activityDefinition(activity: ContentActivity) {
  return ACTIVITY_FIELDS.map(field =>
    JSON.stringify((activity as Record<string, unknown>)[field] ?? null)
  ).join('\0');
}

function itemDefinition(item: AnyContentItem) {
  return JSON.stringify([
    ITEM_FIELDS.map(field => itemValues(item)[field] ?? null),
    item.activities
      .map(
        activity => `${activity.activityId}\0${activityDefinition(activity)}`
      )
      .sort(),
  ]);
}

function byKey<T>(values: T[], key: (value: T) => string): Map<string, T> {
  return new Map(values.map(value => [key(value), value]));
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Compares two parsed lesson manifests by stable identity. It reads declared
 * asset metadata only; use content validation to check the files themselves.
 */
export function diffContentPackages(
  before: AnyContentPackage,
  after: AnyContentPackage,
  options: ContentDiffOptions = {}
): ContentDiffResult {
  const changes: ContentDiffChange[] = [];
  const findings: ContentDiffFinding[] = [];

  const packageFields = changedFields(
    before as unknown as Record<string, unknown>,
    after as unknown as Record<string, unknown>,
    PACKAGE_FIELDS
  );
  if (packageFields.length > 0) {
    changes.push({
      scope: 'package',
      key: before.packageId,
      change: 'modified',
      fields: packageFields,
    });
  }

  // Items and their activities.
  const beforeItems: AnyContentItem[] = before.items;
  const afterItems: AnyContentItem[] = after.items;
  const oldItems = byKey(beforeItems, item => item.itemId);
  const newItems = byKey(afterItems, item => item.itemId);
  const removedItems = beforeItems.filter(item => !newItems.has(item.itemId));
  const addedItems = afterItems.filter(item => !oldItems.has(item.itemId));
  for (const item of removedItems) {
    changes.push({ scope: 'item', key: item.itemId, change: 'removed' });
    for (const activity of item.activities) {
      changes.push({
        scope: 'activity',
        key: `${item.itemId}/${activity.activityId}`,
        change: 'removed',
      });
    }
  }
  for (const item of addedItems) {
    changes.push({ scope: 'item', key: item.itemId, change: 'added' });
    for (const activity of item.activities) {
      changes.push({
        scope: 'activity',
        key: `${item.itemId}/${activity.activityId}`,
        change: 'added',
      });
    }
  }

  const unmatchedAdded = new Map(
    addedItems.map(item => [item.itemId, itemDefinition(item)])
  );
  for (const item of removedItems) {
    const definition = itemDefinition(item);
    const match = [...unmatchedAdded].find(([, value]) => value === definition);
    if (match) {
      unmatchedAdded.delete(match[0]);
      findings.push({
        severity: 'error',
        code: 'item-renamed',
        key: item.itemId,
        renamedTo: match[0],
        message: `Item ${item.itemId} appears renamed to ${match[0]}; renaming changes the Anki GUIDs, so learners get new notes and the old ones stop updating`,
      });
    } else {
      findings.push({
        severity: 'warning',
        code: 'item-removed',
        key: item.itemId,
        message: `Item ${item.itemId} was removed; its notes remain in learners' collections and are no longer updated`,
      });
    }
  }

  for (const oldItem of beforeItems) {
    const newItem = newItems.get(oldItem.itemId);
    if (!newItem) {
      continue;
    }
    const fields = changedFields(
      itemValues(oldItem),
      itemValues(newItem),
      ITEM_FIELDS
    );
    if (fields.length > 0) {
      changes.push({
        scope: 'item',
        key: oldItem.itemId,
        change: 'modified',
        fields,
      });
    }
    const oldActivities = byKey(
      oldItem.activities,
      activity => activity.activityId
    );
    const newActivities = byKey(
      newItem.activities,
      activity => activity.activityId
    );
    const added = newItem.activities.filter(
      activity => !oldActivities.has(activity.activityId)
    );
    const unmatched = new Map(
      added.map(activity => [activity.activityId, activityDefinition(activity)])
    );
    for (const activity of added) {
      changes.push({
        scope: 'activity',
        key: `${oldItem.itemId}/${activity.activityId}`,
        change: 'added',
      });
    }
    for (const oldActivity of oldItem.activities) {
      const key = `${oldItem.itemId}/${oldActivity.activityId}`;
      const newActivity = newActivities.get(oldActivity.activityId);
      if (newActivity) {
        const activityFields = changedFields(
          oldActivity as unknown as Record<string, unknown>,
          newActivity as unknown as Record<string, unknown>,
          ACTIVITY_FIELDS
        );
        if (activityFields.length > 0) {
          changes.push({
            scope: 'activity',
            key,
            change: 'modified',
            fields: activityFields,
          });
        }
        continue;
      }
      changes.push({ scope: 'activity', key, change: 'removed' });
      const definition = activityDefinition(oldActivity);
      const match = [...unmatched].find(([, value]) => value === definition);
      if (match) {
        unmatched.delete(match[0]);
        findings.push({
          severity: 'error',
          code: 'activity-renamed',
          key,
          renamedTo: `${oldItem.itemId}/${match[0]}`,
          message: `Activity ${key} appears renamed to ${oldItem.itemId}/${match[0]}; renaming changes the Anki GUID, so learners get a new note and the old one stops updating`,
        });
      } else {
        findings.push({
          severity: 'warning',
          code: 'activity-removed',
          key,
          message: `Activity ${key} was removed; its note remains in learners' collections and is no longer updated`,
        });
      }
    }
  }

  // Assets, compared by declared metadata.
  const oldAssets = byKey(before.assets, asset => asset.assetId);
  const newAssets = byKey(after.assets, asset => asset.assetId);
  for (const asset of before.assets) {
    const next = newAssets.get(asset.assetId);
    if (!next) {
      changes.push({ scope: 'asset', key: asset.assetId, change: 'removed' });
      continue;
    }
    const fields = changedFields(
      asset as unknown as Record<string, unknown>,
      next as unknown as Record<string, unknown>,
      ASSET_FIELDS
    );
    if (fields.length > 0) {
      changes.push({
        scope: 'asset',
        key: asset.assetId,
        change: 'modified',
        fields,
      });
    }
  }
  for (const asset of after.assets) {
    if (!oldAssets.has(asset.assetId)) {
      changes.push({ scope: 'asset', key: asset.assetId, change: 'added' });
    }
  }

  // Identity and revision continuity.
  if (before.packageId !== after.packageId) {
    findings.push({
      severity: 'error',
      code: 'package-id-changed',
      message: `packageId changed from ${before.packageId} to ${after.packageId}; every Anki GUID changes, so learners get a separate set of notes`,
    });
  }
  const contentChanged = changes.some(
    change =>
      change.change !== 'modified' ||
      (change.fields ?? []).some(field => !NON_CONTENT_FIELDS.has(field))
  );
  if (after.revision < before.revision) {
    findings.push({
      severity: 'error',
      code: 'revision-decreased',
      message: `revision decreased from ${before.revision} to ${after.revision}; Anki updates are not guaranteed to roll back`,
    });
  } else if (contentChanged && after.revision === before.revision) {
    findings.push({
      severity: 'error',
      code: 'revision-not-incremented',
      message: `Content changed but revision is still ${after.revision}; increase revision (and --modified-at when exporting)`,
    });
  }

  // Publication declarations.
  const publication = (
    key: string | undefined,
    label: string,
    old: Pick<Asset, 'visibility' | 'license'>,
    next: Pick<Asset, 'visibility' | 'license'>
  ) => {
    if (old.visibility === 'public' && next.visibility === 'private') {
      findings.push({
        severity: 'warning',
        code: 'visibility-narrowed',
        key,
        message: `${label} changed from public to private; public releases that include it will be refused`,
      });
    } else if (old.visibility === 'private' && next.visibility === 'public') {
      findings.push({
        severity: 'warning',
        code: 'visibility-widened',
        key,
        message: `${label} changed from private to public; confirm it is approved for publication`,
      });
    }
    if (old.license !== next.license) {
      findings.push({
        severity: 'warning',
        code: 'license-changed',
        key,
        message: old.license
          ? next.license
            ? `${label} license declaration changed`
            : `${label} license declaration was removed`
          : `${label} license declaration was added`,
      });
    }
  };
  publication(undefined, 'Package', before, after);
  for (const asset of before.assets) {
    const next = newAssets.get(asset.assetId);
    if (next) {
      publication(asset.assetId, `Asset ${asset.assetId}`, asset, next);
    }
  }
  if (options.public) {
    try {
      assertPublicContent(after);
    } catch (error) {
      findings.push({
        severity: 'error',
        code: 'not-public',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  changes.sort(
    (a, b) =>
      SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope) ||
      compareText(a.key, b.key) ||
      compareText(a.change, b.change)
  );
  findings.sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) ||
      compareText(a.code, b.code) ||
      compareText(a.key ?? '', b.key ?? '')
  );
  const count = (kind: ContentDiffChangeKind) =>
    changes.filter(change => change.change === kind).length;
  return {
    old: { packageId: before.packageId, revision: before.revision },
    new: { packageId: after.packageId, revision: after.revision },
    contentChanged,
    changes,
    findings,
    counts: {
      added: count('added'),
      removed: count('removed'),
      modified: count('modified'),
      errors: findings.filter(finding => finding.severity === 'error').length,
      warnings: findings.filter(finding => finding.severity === 'warning')
        .length,
    },
  };
}

/** Whether a diff should block a release under the given policy. */
export function contentDiffFails(
  result: ContentDiffResult,
  failOn: ContentDiffFailOn = 'error'
): boolean {
  switch (failOn) {
    case 'never':
      return false;
    case 'warning':
      return result.counts.errors + result.counts.warnings > 0;
    case 'error':
      return result.counts.errors > 0;
  }
}
