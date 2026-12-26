import { useEffect, useRef, useState } from 'react';
import { PracticeSession } from '@ankiniki/learning-ui';
import {
  DEFAULT_DAILY_SESSION_LIMIT,
  buildPracticeSteps,
  selectDailyPracticeKeys,
  type AudioAssetResolver,
  type PracticeSessionState,
} from '@ankiniki/learning';
import {
  forgetRecentLesson,
  listRecentLessons,
  loadHistory,
  openLesson,
  type RecentLesson,
} from '../lesson';
import { desktopApi } from '../desktopApi';
import { useAppearance } from '../theme';
import '../styles/practice.css';

type Lesson = NonNullable<Awaited<ReturnType<typeof openLesson>>>;
type History = Awaited<ReturnType<typeof loadHistory>>;
type Mode = 'all' | 'audio' | 'speak' | 'daily-speak' | 'review' | 'resume';

function LessonPractice({
  lesson,
  history,
  mode,
  selectedKeys,
  autoStartSpeak,
}: {
  lesson: Lesson;
  history: History | null;
  mode: Mode;
  selectedKeys?: ReadonlyArray<string>;
  autoStartSpeak: boolean;
}) {
  const appearance = useAppearance();
  const [resolve, setResolve] = useState<AudioAssetResolver>();
  const [status, setStatus] = useState('');
  const sequence = useRef(0);
  useEffect(() => {
    const urls = new Map<string, string>();
    for (const [id, blob] of lesson.audio) {
      urls.set(id, URL.createObjectURL(blob));
    }
    setResolve(
      () => (asset: { assetId: string }) => urls.get(asset.assetId) ?? null
    );
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [lesson]);

  const checkpoint = (state: PracticeSessionState) => {
    if (!history) {
      return;
    }
    const current = ++sequence.current;
    setStatus('保存中…');
    history
      .save(state)
      .then(() => {
        if (sequence.current === current) {
          setStatus('この端末に保存しました');
        }
      })
      .catch(() => {
        if (sequence.current === current) {
          setStatus('保存に失敗しました。最新の自己評価は未保存です。');
        }
      });
  };

  return (
    <>
      <p role='status' className='practice-note'>
        {status}
      </p>
      {resolve && (
        <PracticeSession
          content={lesson.content}
          appearance={appearance}
          storage={null}
          activityKinds={
            mode === 'audio'
              ? ['audio-response']
              : mode === 'speak'
                ? ['speak']
                : undefined
          }
          activityKeys={
            mode === 'daily-speak'
              ? selectedKeys
              : mode === 'review'
                ? history?.review
                : mode === 'resume'
                  ? history?.resume?.activityKeys
                  : undefined
          }
          initialAttempts={
            mode === 'resume' ? history?.resume?.initialAttempts : undefined
          }
          onRated={checkpoint}
          resolveAudioAsset={resolve}
          autoStartSpeak={autoStartSpeak}
          onOpenSource={url => void desktopApi.dialog.message(url)}
        />
      )}
    </>
  );
}

export function PracticeView() {
  const [opened, setOpened] = useState<{
    lesson: Lesson;
    history: History | null;
  }>();
  const [mode, setMode] = useState<Mode>();
  const [selectedKeys, setSelectedKeys] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recent, setRecent] = useState<RecentLesson[]>([]);
  const refreshRecent = () =>
    listRecentLessons()
      .then(setRecent)
      .catch(() => setRecent([]));
  useEffect(() => {
    void refreshRecent();
  }, []);
  const forget = async (id: string) => {
    setError('');
    await forgetRecentLesson(id).catch(() =>
      setError('一覧を更新できませんでした。')
    );
    await refreshRecent();
  };
  const close = () => {
    setOpened(undefined);
    setError('');
    void refreshRecent();
  };
  const open = async (recentId?: string) => {
    setBusy(true);
    setError('');
    try {
      const lesson = await openLesson(recentId);
      if (!lesson) {
        return;
      }
      const history = await loadHistory(lesson.content).catch(() => null);
      setOpened({ lesson, history });
      setMode(undefined);
      setSelectedKeys(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : '教材を開けませんでした。');
    } finally {
      setBusy(false);
    }
  };
  const back = async () => {
    if (!opened) {
      return;
    }
    setBusy(true);
    const history = await loadHistory(opened.lesson.content).catch(() => null);
    setOpened({ ...opened, history });
    setMode(undefined);
    setSelectedKeys(undefined);
    setBusy(false);
  };
  const history = opened?.history;
  const steps = opened ? buildPracticeSteps(opened.lesson.content) : [];
  const audioCount = steps.filter(
    step => step.activity.kind === 'audio-response'
  ).length;
  const speakCount = steps.filter(
    step => step.activity.kind === 'speak'
  ).length;
  const dailySpeak =
    opened && speakCount > 0
      ? selectDailyPracticeKeys(
          opened.lesson.content,
          history?.progress.runs ?? [],
          { limit: DEFAULT_DAILY_SESSION_LIMIT, activityKinds: ['speak'] }
        )
      : null;
  const speakKeys = new Set(
    steps.filter(step => step.activity.kind === 'speak').map(step => step.key)
  );
  const resumeAllSpeak =
    !!history?.resume &&
    history.resume.activityKeys.every(key => speakKeys.has(key));
  const last = history?.last?.attempts.at(-1);
  return (
    <section lang='ja' className='practice-view'>
      <header>
        <h1>教材練習</h1>
        {mode ? (
          <button className='lesson-action' disabled={busy} onClick={back}>
            教材に戻る
          </button>
        ) : (
          opened && (
            <button className='lesson-action' disabled={busy} onClick={close}>
              教材を選び直す
            </button>
          )
        )}
      </header>
      {error && <p role='alert'>{error}</p>}
      {opened && !history && (
        <p role='alert'>
          履歴を読み込めませんでした。既存の記録を保護するため、今回は保存せずに練習できます。
        </p>
      )}
      {!opened ? (
        <div className='lesson-panel'>
          <h2>この端末の教材を開く</h2>
          <p>
            content.json と音声の入ったフォルダを選んでください。Anki
            を起動せずに練習できます。
          </p>
          <button
            className='lesson-action primary'
            onClick={() => open()}
            disabled={busy}
          >
            {busy ? '読み込み中…' : '教材フォルダを選択'}
          </button>
          <p className='practice-note'>
            自己評価は端末内に保存されます。教材フォルダには書き込みません。
          </p>
          {recent.length > 0 && (
            <div className='lesson-recent'>
              <h3 id='recent-lessons'>最近の教材</h3>
              <ul aria-labelledby='recent-lessons'>
                {recent.map(({ id, title, folder }) => (
                  <li key={id}>
                    <button
                      className='lesson-action'
                      disabled={busy}
                      onClick={() => open(id)}
                    >
                      {title || folder}
                      <span className='practice-note'>{folder}</span>
                    </button>
                    <button
                      className='lesson-action'
                      disabled={busy}
                      aria-label={`${title || folder} を一覧から外す`}
                      onClick={() => forget(id)}
                    >
                      外す
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : mode ? (
        <fieldset className='lesson-session' disabled={busy}>
          <LessonPractice
            {...opened}
            mode={mode}
            selectedKeys={selectedKeys}
            autoStartSpeak={
              mode === 'daily-speak' ||
              mode === 'speak' ||
              (mode === 'resume' && resumeAllSpeak)
            }
          />
        </fieldset>
      ) : (
        <div className='lesson-panel'>
          <h2>{opened.lesson.content.title}</h2>
          <p>
            全 {steps.length} 問
            {speakCount > 0 ? ` · 発話 ${speakCount} 問` : ''}
            {audioCount > 0 || speakCount === 0
              ? ` · 音声 ${audioCount} 問`
              : ''}
            {' · '}改訂 {opened.lesson.content.revision}
          </p>
          {last && (
            <p className='practice-note'>
              前回の練習 {new Date(last.recordedAt).toLocaleString('ja-JP')} ·
              {history?.last?.attempts.length} / {history?.last?.keys.length} 問
            </p>
          )}
          <fieldset className='lesson-actions' disabled={busy}>
            {history?.resume && (
              <button
                className='lesson-action primary'
                onClick={() => {
                  setSelectedKeys(undefined);
                  setMode('resume');
                }}
              >
                続きから（{history.resume.initialAttempts.length + 1} 問目）
              </button>
            )}
            {dailySpeak && dailySpeak.keys.length > 0 && (
              <button
                className={
                  history?.resume ? 'lesson-action' : 'lesson-action primary'
                }
                onClick={() => {
                  setSelectedKeys(dailySpeak.keys);
                  setMode('daily-speak');
                }}
              >
                今日の短い発話練習（{dailySpeak.keys.length} 問）
              </button>
            )}
            <button
              className={
                history?.resume || (dailySpeak && dailySpeak.keys.length > 0)
                  ? 'lesson-action'
                  : 'lesson-action primary'
              }
              onClick={() => {
                setSelectedKeys(undefined);
                setMode('all');
              }}
            >
              全問を練習
            </button>
            {audioCount > 0 && audioCount < steps.length && (
              <button
                className='lesson-action'
                onClick={() => {
                  setSelectedKeys(undefined);
                  setMode('audio');
                }}
              >
                音声だけ練習
              </button>
            )}
            {speakCount > 0 && speakCount < steps.length && (
              <button
                className='lesson-action'
                onClick={() => {
                  setSelectedKeys(undefined);
                  setMode('speak');
                }}
              >
                発話だけ練習
              </button>
            )}
            {!!history?.review.length && (
              <button
                className='lesson-action'
                onClick={() => {
                  setSelectedKeys(undefined);
                  setMode('review');
                }}
              >
                見直し（{history.review.length} 問）
              </button>
            )}
          </fieldset>
          {dailySpeak && dailySpeak.keys.length > 0 && (
            <p className='practice-note'>
              今日の短い発話練習では、見直し（{dailySpeak.counts.needsReview}
              ）・未練習（{dailySpeak.counts.unseen}）・復習（
              {dailySpeak.counts.recalled}）から最大{' '}
              {DEFAULT_DAILY_SESSION_LIMIT}{' '}
              問を選び、カウントダウンと端末音声で進めます。
            </p>
          )}
          <p className='practice-note'>
            「あいまい」「もう一度」を選んだ問題を見直せます。自己評価のたびに再開位置が更新されます。
          </p>
        </div>
      )}
    </section>
  );
}
