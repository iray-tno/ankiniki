import { useState } from 'react';
import { desktopApi } from '../desktopApi';
import type { RestorePreview } from '../types';
import '../styles/practice.css';

const notes = (n: number) => `${n} note${n === 1 ? '' : 's'}`;

/** Brings notes of an `.apkg` back through Anki, after showing which. */
export function RestoreBackup({ onRestored }: { onRestored: () => void }) {
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const choose = () =>
    run(async () => {
      const next = await desktopApi.anki.previewRestore();
      if (next) {
        setPreview(next);
      }
    });

  const restore = (id: number) =>
    run(async () => {
      if (!(await desktopApi.dialog.confirm('Import this backup into Anki?'))) {
        return;
      }
      const answer = await desktopApi.anki.applyRestore(id);
      if (answer.status === 'changed') {
        setPreview(answer.preview);
        setError(
          'Anki changed since this was shown, so nothing was imported. Check the numbers again.'
        );
        return;
      }
      setPreview(null);
      setMessage(`Backup imported: ${notes(answer.restored)} came back.`);
      if (answer.missing.length > 0) {
        setError(
          `${notes(answer.missing.length)} did not come back under the old ID: ${answer.missing.slice(0, 10).join(', ')}`
        );
      }
      onRestored();
    });

  const openInAnki = (id: number) =>
    run(async () => {
      await desktopApi.anki.openRestoreInAnki(id);
      setPreview(null);
      setMessage("Continue in Anki's import dialog.");
    });

  const plan = preview?.plan;
  const changes = plan ? plan.missing.length + plan.updated.length : 0;
  return (
    <section className='restore-backup'>
      <button className='lesson-action' disabled={busy} onClick={choose}>
        {busy ? 'Working…' : 'Restore a backup'}
      </button>
      {message && <p role='status'>{message}</p>}
      {error && <p role='alert'>{error}</p>}
      {preview && (
        <div className='lesson-panel'>
          <h2>{preview.fileName}</h2>
          {plan ? (
            <ul>
              <li>
                {notes(plan.missing.length)} not in Anki: back with scheduling
                and review history
              </li>
              <li>
                {notes(plan.updated.length)} older in Anki: text replaced by the
                file&apos;s
              </li>
              <li>
                {notes(plan.kept.length)} left as now, with their text and
                scheduling
              </li>
            </ul>
          ) : (
            <p>
              Only Anki can tell what is in this file, because it uses a newer
              format.
            </p>
          )}
          <p className='practice-note'>
            The scheduling of cards that still exist cannot be turned back. To
            get back text that an update replaced, use Undo on the Import
            screen. For other changed text, open the file in Anki and set it to
            always update notes.
          </p>
          <div className='lesson-actions'>
            {changes > 0 && (
              <button
                className='lesson-action primary'
                disabled={busy}
                onClick={() => restore(preview.id)}
              >
                Restore {notes(changes)}
              </button>
            )}
            <button
              className='lesson-action'
              disabled={busy}
              onClick={() => openInAnki(preview.id)}
            >
              Open in Anki
            </button>
            <button
              className='lesson-action'
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              Close
            </button>
          </div>
        </div>
      )}
      <style>{`
        .restore-backup { margin-bottom: 1.5rem; color: var(--text-primary); }
        .restore-backup > p { margin-top: 0.75rem; overflow-wrap: anywhere; }
        .restore-backup .lesson-panel { margin-top: 1rem; }
        .restore-backup ul { padding-left: 1.25rem; list-style: disc; }
      `}</style>
    </section>
  );
}
