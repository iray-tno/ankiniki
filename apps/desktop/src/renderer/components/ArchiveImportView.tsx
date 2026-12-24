import { useState } from 'react';
import type {
  ExchangeUpdatePlan,
  ExchangeUpdateResult,
  MediaPlan,
  ModelPlan,
  NotePlan,
  UpdateBlockReason,
} from '@ankiniki/shared';
import { desktopApi } from '../desktopApi';
import type { ArchivePreview, DeckBackup, ImportMode } from '../types';
import { BackupList } from './BackupList';
import { NoteUpdates } from './NoteUpdates';
import { PastUpdates } from './PastUpdates';
import '../styles/practice.css';
import '../styles/archive-import.css';

/** Long lists are cut; the counts above them are always complete. */
const MAX_LISTED = 50;

type Step = NonNullable<ExchangeUpdateResult['failure']>['step'];

const STEP_NAMES: Record<Step, string> = {
  model: 'note type',
  deck: 'deck',
  media: 'media',
  note: 'adding',
  move: 'moving cards of',
  update: 'updating',
};

const BLOCK_REASONS: Record<UpdateBlockReason, string> = {
  'model-conflict': 'its note type conflicts',
  'duplicate-or-empty': 'Anki reports a duplicate or empty first field',
  ambiguous: 'more than one note could be the same note',
  'newer-in-anki': 'edited in Anki after the archive was created',
  'age-unknown': 'it is not known whether Anki has a newer version',
};

const IMPORT_ONLY: ImportMode = { update: false, overwriteNewer: false };

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function List({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <section>
      <h3>{title}</h3>
      <ul>
        {items.slice(0, MAX_LISTED).map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
      {items.length > MAX_LISTED && (
        <p className='practice-note'>and {items.length - MAX_LISTED} more</p>
      )}
    </section>
  );
}

function conflicts({ create, blocked }: ExchangeUpdatePlan): string[] {
  const { models, media, notes } = create;
  const blockedNotes = [
    ...notes.flatMap((note: NotePlan) =>
      note.action === 'blocked' ? [note] : []
    ),
    ...blocked,
  ];
  return [
    ...models.flatMap((model: ModelPlan) =>
      model.action === 'conflict'
        ? [`Note type "${model.name}": ${model.differences.join('; ')}`]
        : []
    ),
    ...media.flatMap((file: MediaPlan) =>
      file.action === 'conflict'
        ? [`Media "${file.name}": a different file with this name exists`]
        : []
    ),
    ...blockedNotes.map(
      note => `Note ${note.noteId}: ${BLOCK_REASONS[note.reason]}`
    ),
  ];
}

/** What the button writes, or null when Anki already has everything. */
function actionLabel({ create, updates }: ExchangeUpdatePlan): string | null {
  const s = create.summary;
  const added = count(s.notesToCreate, 'note');
  if (updates.length > 0) {
    const updated = `Update ${count(updates.length, 'note')}`;
    return s.notesToCreate > 0
      ? `${updated} and import ${added}`
      : `${updated} in Anki`;
  }
  return s.notesToCreate + s.modelsToCreate + s.mediaToStore > 0
    ? `Import ${added} into Anki`
    : null;
}

function PlanDetails({ preview }: { preview: ArchivePreview }) {
  const { mode } = preview;
  const { create: plan, updates, unchanged, blocked } = preview.plan;
  const { canApply } = preview.plan;
  const s = plan.summary;
  const created = <T extends { name: string; action: string }>(items: T[]) =>
    items.filter(item => item.action === 'create').map(item => item.name);
  const rows: Array<[string, string]> = [
    [
      'Notes',
      `${s.notesToCreate} new, ${s.notesBlocked + blocked.length} blocked, ${count(s.cardMoves, 'card')} to move to another deck`,
    ],
    ...(mode.update
      ? [
          [
            'In Anki',
            `${count(updates.length, 'note')} to update, ${unchanged.length} unchanged`,
          ] as [string, string],
        ]
      : []),
    [
      'Note types',
      `${s.modelsToCreate} new, ${plan.models.length - s.modelsToCreate - s.modelConflicts} identical, ${s.modelConflicts} conflicting`,
    ],
    [
      'Media',
      `${s.mediaToStore} new, ${s.mediaIdentical} identical, ${s.mediaConflicts} conflicting`,
    ],
    ['Decks', `${s.decksToCreate} new of ${plan.decks.length}`],
  ];
  return (
    <div className='lesson-panel archive-plan'>
      <h2>{preview.fileName}</h2>
      <p className='practice-note'>
        Created {new Date(preview.createdAt).toLocaleString()} by{' '}
        {preview.generator} from {preview.sourceDecks.join(', ')}
      </p>
      <p role='status' className={canApply ? 'plan-ok' : 'plan-blocked'}>
        {canApply
          ? actionLabel(preview.plan)
            ? 'No conflicts. This archive can be imported.'
            : 'Anki already has everything in this archive.'
          : 'This archive cannot be imported until the conflicts are resolved.'}
      </p>
      <dl>
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <List title='Conflicts' items={conflicts(preview.plan)} />
      <NoteUpdates key={preview.id} updates={updates} />
      <List title='New note types' items={created(plan.models)} />
      <List title='New decks' items={created(plan.decks)} />
      <p className='practice-note'>
        Scheduling, review history, note GUIDs and deck options are not part of
        an archive.
      </p>
    </div>
  );
}

interface Outcome {
  fileName: string;
  mode: ImportMode;
  result: ExchangeUpdateResult;
}

function ImportOutcome({ fileName, mode, result }: Outcome) {
  const { failure } = result;
  const notes = `${result.notesAdded.length} added${
    mode.update ? `, ${result.notesUpdated.length} updated` : ''
  }`;
  return (
    <div className='lesson-panel archive-plan'>
      <h2>{fileName}</h2>
      <p role='status' className={failure ? 'plan-blocked' : 'plan-ok'}>
        {failure
          ? `Import stopped at ${STEP_NAMES[failure.step]} "${failure.item}": ${failure.message}`
          : `Import finished: ${count(result.notesAdded.length, 'note')} added${
              mode.update ? `, ${result.notesUpdated.length} updated` : ''
            }.`}
      </p>
      {failure && (
        <p>
          Everything listed here was already written to Anki and stays there.
          After a timeout, Anki may also have finished the step that stopped.
          Opening the archive again shows notes that were already written as{' '}
          {mode.update ? 'unchanged' : 'blocked'}.
        </p>
      )}
      <dl>
        {[
          ['Notes', notes],
          ['Cards', `${result.cardsMoved} moved to another deck`],
          ['Media', `${result.mediaStored.length} stored`],
        ].map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <List title='Warnings' items={result.warnings} />
      <List title='Note types created' items={result.modelsCreated} />
      <List title='Decks created' items={result.decksCreated} />
    </div>
  );
}

export function ArchiveImportView() {
  const [preview, setPreview] = useState<ArchivePreview | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** For the next archive; a preview has its own. */
  const [nextMode, setNextMode] = useState(IMPORT_ONLY);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const [backUpFirst, setBackUpFirst] = useState(true);
  const [backups, setBackups] = useState<DeckBackup[]>([]);
  const [busy, setBusy] = useState<'reading' | 'importing' | null>(null);

  const mode = preview?.mode ?? nextMode;
  const label = preview?.plan.canApply ? actionLabel(preview.plan) : null;
  // Offered only when it matters, so that it is not left on by habit.
  const offerOverwrite =
    mode.overwriteNewer ||
    preview?.plan.blocked.some(note =>
      ['newer-in-anki', 'age-unknown'].includes(note.reason)
    );

  const run = async (
    kind: 'reading' | 'importing',
    work: () => Promise<void>
  ) => {
    setBusy(kind);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const open = () =>
    run('reading', async () => {
      try {
        const next = await desktopApi.anki.previewArchiveImport({
          update: mode.update,
          overwriteNewer: false,
        });
        if (next) {
          setPreview(next);
          setOutcome(null);
          setChanged(false);
          setBackups([]);
        }
      } catch (err) {
        // An older plan next to a new error would be misleading.
        setPreview(null);
        setOutcome(null);
        throw err;
      }
    });

  const changeMode = (next: ImportMode) => {
    setNextMode({ ...next, overwriteNewer: false });
    setOutcome(null);
    if (preview) {
      void run('reading', async () => {
        setPreview(await desktopApi.anki.replanArchiveImport(preview.id, next));
        setChanged(false);
      });
    }
  };

  const apply = ({ id, fileName, mode, plan }: ArchivePreview) =>
    run('importing', async () => {
      const updates = plan.updates.length;
      if (
        updates > 0 &&
        !(await desktopApi.dialog.confirm(
          `Change ${count(updates, 'existing note')}? ${
            backUpFirst
              ? 'Their decks are backed up first, to a folder you choose next.'
              : 'Undo in the list of past updates can put the replaced text back.'
          }`
        ))
      ) {
        return;
      }
      if (updates > 0 && backUpFirst) {
        let written: DeckBackup[] | null;
        try {
          written = await desktopApi.anki.backUpPreviewedNotes(id);
        } catch (err) {
          throw new Error(
            `The backup failed, so nothing was changed. ${err instanceof Error ? err.message : String(err)}`
          );
        }
        if (!written) {
          return;
        }
        setBackups(written);
      }
      const answer = await desktopApi.anki.applyArchiveImport(id);
      if (answer.status === 'changed') {
        setPreview(answer.preview);
        setChanged(true);
      } else {
        setPreview(null);
        setOutcome({ fileName, mode, result: answer.result });
      }
    });

  return (
    <div className='practice-view'>
      <header>
        <h1>Import</h1>
      </header>
      <p>
        Open an exchange archive (<code>.zip</code> from{' '}
        <code>ankiniki export --format archive</code>) to see what importing it
        would change. Anki must be running. Nothing is written until you import.
      </p>
      <fieldset className='archive-mode' disabled={busy !== null}>
        <legend>Notes that are already in Anki</legend>
        <label>
          <input
            type='radio'
            name='archive-mode'
            checked={!mode.update}
            onChange={() => changeMode(IMPORT_ONLY)}
          />
          Do not change them; stop if the archive has any
        </label>
        <label>
          <input
            type='radio'
            name='archive-mode'
            checked={mode.update}
            onChange={() => changeMode({ update: true, overwriteNewer: false })}
          />
          Update them from the archive, and add the rest
        </label>
        {offerOverwrite && (
          <label>
            <input
              type='checkbox'
              checked={mode.overwriteNewer}
              onChange={event =>
                changeMode({
                  update: true,
                  overwriteNewer: event.target.checked,
                })
              }
            />
            Also overwrite notes edited in Anki after the archive was created
          </label>
        )}
      </fieldset>
      <p>
        <button
          className={`lesson-action${label ? '' : ' primary'}`}
          disabled={busy !== null}
          onClick={open}
        >
          {busy === 'reading' ? 'Reading…' : 'Open archive'}
        </button>
      </p>
      {error && (
        <p role='alert' className='archive-error'>
          {error}
        </p>
      )}
      {preview && changed && (
        <p role='alert'>
          The archive or Anki changed since the preview, so nothing was written.
          Check the new plan below.
        </p>
      )}
      {preview && <PlanDetails preview={preview} />}
      {preview && label && (
        <>
          {preview.plan.updates.length > 0 && (
            <p>
              <label>
                <input
                  type='checkbox'
                  checked={backUpFirst}
                  disabled={busy !== null}
                  onChange={event => setBackUpFirst(event.target.checked)}
                />{' '}
                Back up the decks of the changed notes first
              </label>
            </p>
          )}
          <p>
            <button
              className='lesson-action primary'
              disabled={busy !== null}
              onClick={() => apply(preview)}
            >
              {busy === 'importing' ? 'Importing…' : label}
            </button>
          </p>
          <p className='practice-note'>
            Changes to existing notes can be undone below; what is added stays.
            Keep this app and Anki open until it finishes.
          </p>
        </>
      )}
      {backups.length > 0 && <BackupList backups={backups} />}
      {outcome && <ImportOutcome {...outcome} />}
      <PastUpdates disabled={busy !== null} />
    </div>
  );
}
