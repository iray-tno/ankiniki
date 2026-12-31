import { useEffect, useState } from 'react';
import type { UndoPlan } from '@ankiniki/shared';
import { desktopApi } from '../desktopApi';
import type { RecordedUpdate } from '../types';
import { FieldChanges } from './NoteUpdates';

const PAGE = 20;

const notes = (n: number) => `${n} note${n === 1 ? '' : 's'}`;

function UndoDetails({ plan }: { plan: UndoPlan }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      <p role='status'>
        {notes(plan.undos.length)} to change back, {plan.unchanged.length}{' '}
        already as before, {plan.skipped.length} left alone
      </p>
      {plan.skipped.length > 0 && (
        <ul>
          {plan.skipped.map(note => (
            <li key={note.noteId}>
              Note {note.noteId}:{' '}
              {note.reason === 'missing'
                ? 'no longer in Anki'
                : `edited in Anki after the update (${note.fields.join(', ')})`}
            </li>
          ))}
        </ul>
      )}
      {plan.undos.slice(0, shown).map(undo => (
        <article key={undo.noteId} className='note-update'>
          <h4>Note {undo.noteId}</h4>
          <FieldChanges fields={undo.fields} newLabel='Old' />
          {undo.tagsToRemove.length > 0 && (
            <p>
              <strong>Tags to remove:</strong> {undo.tagsToRemove.join(', ')}
            </p>
          )}
          {undo.tagsToAdd.length > 0 && (
            <p>
              <strong>Tags to put back:</strong> {undo.tagsToAdd.join(', ')}
            </p>
          )}
        </article>
      ))}
      {plan.undos.length > shown && (
        <button
          className='lesson-action'
          onClick={() => setShown(shown + PAGE)}
        >
          Show more ({plan.undos.length - shown} left)
        </button>
      )}
    </>
  );
}

/** Updates of existing notes made here or with the CLI, and undoing them. */
export function PastUpdates({ disabled }: { disabled: boolean }) {
  const [updates, setUpdates] = useState<RecordedUpdate[]>([]);
  const [shown, setShown] = useState(5);
  const [open, setOpen] = useState<{ id: string; plan: UndoPlan } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // `disabled` ends with an import, which may have added one.
  useEffect(() => {
    if (!disabled) {
      desktopApi.anki.listUpdates().then(setUpdates, () => setUpdates([]));
    }
  }, [disabled]);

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

  const preview = (id: string) =>
    run(async () => {
      setOpen(null);
      setOpen({ id, plan: await desktopApi.anki.previewUpdateUndo(id) });
    });

  const undo = (id: string, plan: UndoPlan) =>
    run(async () => {
      if (
        !(await desktopApi.dialog.confirm(
          `Change ${notes(plan.undos.length)} back?`
        ))
      ) {
        return;
      }
      const answer = await desktopApi.anki.undoUpdate(id, plan);
      if (answer.status === 'changed') {
        setOpen({ id, plan: answer.plan });
        setError(
          'Anki changed since this was shown, so nothing was written. Check the changes again.'
        );
        return;
      }
      setOpen(null);
      const { undone, failure } = answer.result;
      const done = `${notes(undone.length)} changed back.`;
      if (failure) {
        setError(
          `${done} Stopped at note ${failure.noteId}: ${failure.message}`
        );
      } else {
        setMessage(done);
      }
      setUpdates(await desktopApi.anki.listUpdates());
    });

  if (updates.length === 0) {
    return null;
  }
  return (
    <section className='lesson-panel archive-plan'>
      <h2>Past updates of existing notes</h2>
      <p className='practice-note'>
        The replaced text is kept on this computer, also for updates made with
        the CLI. Undoing leaves alone notes edited in Anki since, and notes the
        import added.
      </p>
      {message && <p role='status'>{message}</p>}
      {error && (
        <p role='alert' className='archive-error'>
          {error}
        </p>
      )}
      <ul className='past-updates'>
        {updates.slice(0, shown).map(update => (
          <li key={update.id}>
            <span>
              {new Date(update.createdAt).toLocaleString()}:{' '}
              {notes(update.notes)} from {update.source}
              {update.undoneAt && ' (undone)'}
            </span>{' '}
            {!update.undoneAt && (
              <button
                className='lesson-action'
                disabled={disabled || busy}
                onClick={() => preview(update.id)}
              >
                Undo…
              </button>
            )}
            {open?.id === update.id && (
              <div>
                <UndoDetails plan={open.plan} />
                {open.plan.undos.length > 0 && (
                  <p>
                    <button
                      className='lesson-action primary'
                      disabled={disabled || busy}
                      onClick={() => undo(open.id, open.plan)}
                    >
                      Change {notes(open.plan.undos.length)} back
                    </button>
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {updates.length > shown && (
        <button
          className='lesson-action'
          onClick={() => setShown(updates.length)}
        >
          Show all {updates.length}
        </button>
      )}
    </section>
  );
}
