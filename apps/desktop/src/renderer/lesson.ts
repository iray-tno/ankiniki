import { invoke } from '@tauri-apps/api/core';
import {
  AnyContentPackageSchema,
  type AnyContentPackage,
} from '@ankiniki/shared';
import {
  buildPracticeSteps,
  PracticeAttemptSchema,
  type PracticeSessionState,
} from '@ankiniki/learning';
import { z } from 'zod';
import { isTauri } from './desktopApi';

interface LessonSnapshot {
  content: unknown;
  audio: string[];
}

const errors: Record<string, string> = {
  manifest:
    'content.json がある教材フォルダを選んでください。対応形式は v1 と v2 です。',
  asset: '教材フォルダ内で音声ファイルが見つからないか、読み取れません。',
  path: '音声ファイルには教材フォルダ内の相対パスを指定してください。',
  size: '音声サイズが宣言と一致しないか、教材の定義が 4 MiB を超えています。',
  limit: '音声の合計が 32 MiB を超えています。教材を分割してください。',
  folder:
    '教材フォルダが見つかりません。移動した場合は、フォルダを選び直してください。',
  hash: '音声の SHA-256 が一致しません。教材を再構築してください。',
};

export interface RecentLesson {
  id: string;
  title: string;
  folder: string;
}

/** Lessons opened before on this device; empty outside the desktop app. */
export async function listRecentLessons(): Promise<RecentLesson[]> {
  return isTauri() ? invoke<RecentLesson[]>('list_recent_lessons') : [];
}

export async function forgetRecentLesson(id: string): Promise<void> {
  await invoke('forget_recent_lesson', { id });
}

/** Opens a listed lesson by id, or asks for a folder. Null when cancelled. */
export async function openLesson(recentId?: string) {
  if (!isTauri()) {
    throw new Error('教材を開くにはデスクトップアプリを使用してください。');
  }
  const snapshot = await (
    recentId === undefined
      ? invoke<LessonSnapshot | null>('open_lesson')
      : invoke<LessonSnapshot>('open_recent_lesson', { id: recentId })
  ).catch((err: unknown) => {
    throw new Error(
      typeof err === 'string' && Object.hasOwn(errors, err)
        ? errors[err]
        : '教材を読み込めませんでした。'
    );
  });
  if (!snapshot) {
    return null;
  }
  const parsed = AnyContentPackageSchema.safeParse(snapshot.content);
  if (!parsed.success || parsed.data.assets.length !== snapshot.audio.length) {
    throw new Error(
      '教材の形式が不正です。content validate で内容を確認してください。'
    );
  }
  const content = parsed.data;
  const audio = new Map(
    content.assets.map((asset, i) => {
      // Avoid materializing an array of individual characters for larger clips.
      const decoded = atob(snapshot.audio[i]);
      const bytes = new Uint8Array(decoded.length);
      for (let j = 0; j < decoded.length; j++) {
        bytes[j] = decoded.charCodeAt(j);
      }
      return [
        asset.assetId,
        new Blob([bytes], { type: asset.mediaType }),
      ] as const;
    })
  );
  return { content, audio };
}

const runSchema = z
  .object({
    keys: z.array(z.string()).min(1),
    attempts: z
      .array(
        PracticeAttemptSchema.pick({ rating: true, recordedAt: true }).extend({
          recordedAt: z.string().datetime(),
        })
      )
      .min(1),
  })
  .strict();

const progressSchema = z
  .object({
    version: z.literal(1),
    packageId: z.string(),
    revision: z.number().int(),
    runs: z.array(runSchema),
  })
  .strict();

type Progress = z.infer<typeof progressSchema>;
type Run = Progress['runs'][number];

function readProgress(content: AnyContentPackage, value: unknown) {
  const progress = progressSchema.parse(value);
  const steps = new Map(
    buildPracticeSteps(content).map(step => [step.key, step])
  );
  if (
    progress.packageId !== content.packageId ||
    progress.revision !== content.revision ||
    progress.runs.some(
      run =>
        run.attempts.length > run.keys.length ||
        new Set(run.keys).size !== run.keys.length ||
        run.keys.some(key => !steps.has(key))
    )
  ) {
    throw new Error('Incompatible practice history');
  }
  const last = progress.runs.at(-1);
  const resume =
    last && last.attempts.length < last.keys.length
      ? {
          activityKeys: last.keys,
          initialAttempts: last.attempts.map((attempt, i) => {
            const { key, itemId, activityId } = steps.get(last.keys[i])!;
            return { ...attempt, activityKey: key, itemId, activityId };
          }),
        }
      : null;
  const review = new Set<string>();
  for (const run of progress.runs) {
    run.attempts.forEach(({ rating }, i) => {
      if (rating === 'recalled') {
        review.delete(run.keys[i]);
      } else {
        review.add(run.keys[i]);
      }
    });
  }
  return { progress, resume, review: [...review], last };
}

// Preserve ordering even when leaving Practice and immediately reopening it.
let pending = Promise.resolve();

export async function loadHistory(content: AnyContentPackage) {
  const { packageId, revision } = content;
  await pending;
  const stored = await invoke<{ token: string; progress: unknown } | null>(
    'load_progress',
    { packageId, revision }
  );
  const history = readProgress(
    content,
    stored === null
      ? { version: 1, packageId, revision, runs: [] }
      : stored.progress
  );
  let token = stored?.token ?? null;
  let runs = history.progress.runs;
  function save(state: PracticeSessionState) {
    const run: Run = {
      keys: state.steps.map(step => step.key),
      attempts: state.attempts.map(({ rating, recordedAt }) => ({
        rating,
        recordedAt,
      })),
    };
    // The first rating starts a new run. A resumed session includes its prefix.
    runs = [...(run.attempts.length === 1 ? runs : runs.slice(0, -1)), run];
    const progress = { version: 1, packageId, revision, runs };
    const write = pending.then(async () => {
      token = await invoke<string>('save_progress', { progress, token });
    });
    pending = write.catch(() => {
      /* The caller displays the failure. */
    });
    return write;
  }
  return { ...history, save };
}
