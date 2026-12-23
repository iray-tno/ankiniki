import { useState } from 'react';
import type {
  ExchangeApplyStep,
  ExchangeImportPlan,
  ExchangeImportResult,
  MediaPlan,
  ModelPlan,
  NotePlan,
} from '@ankiniki/shared';
import { desktopApi } from '../desktopApi';
import type { ArchivePreview } from '../types';
import '../styles/practice.css';
import '../styles/archive-import.css';

/** Long lists are cut; the counts above them are always complete. */
const MAX_LISTED = 50;

const STEP_NAMES: Record<ExchangeApplyStep, string> = {
  model: 'note type',
  deck: 'deck',
  media: 'media',
  note: 'adding',
  move: 'moving cards of',
};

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

function conflicts({ models, media, notes }: ExchangeImportPlan): string[] {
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
    ...notes.flatMap((note: NotePlan) =>
      note.action === 'blocked'
        ? [
            `Note ${note.noteId}: ${
              note.reason === 'model-conflict'
                ? 'its note type conflicts'
                : 'Anki reports a duplicate or empty first field'
            }`,
          ]
        : []
    ),
  ];
}

function PlanDetails({ preview }: { preview: ArchivePreview }) {
  const { plan } = preview;
  const s = plan.summary;
  const created = <T extends { name: string; action: string }>(items: T[]) =>
    items.filter(item => item.action === 'create').map(item => item.name);
  const rows: Array<[string, string]> = [
    [
      'Notes',
      `${s.notesToCreate} new, ${s.notesBlocked} blocked, ${count(s.cardMoves, 'card')} to move to another deck`,
    ],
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
      <p role='status' className={plan.canApply ? 'plan-ok' : 'plan-blocked'}>
        {plan.canApply
          ? 'No conflicts. This archive can be imported.'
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
      <List title='Conflicts' items={conflicts(plan)} />
      <List title='New note types' items={created(plan.models)} />
      <List title='New decks' items={created(plan.decks)} />
      <p className='practice-note'>
        Scheduling, review history, note GUIDs and deck options are not part of
        an archive.
      </p>
    </div>
  );
}

function ImportOutcome({
  fileName,
  result,
}: {
  fileName: string;
  result: ExchangeImportResult;
}) {
  const { failure } = result;
  return (
    <div className='lesson-panel archive-plan'>
      <h2>{fileName}</h2>
      <p role='status' className={failure ? 'plan-blocked' : 'plan-ok'}>
        {failure
          ? `Import stopped at ${STEP_NAMES[failure.step]} "${failure.item}": ${failure.message}`
          : `Import finished: ${count(result.notesAdded.length, 'note')} added.`}
      </p>
      {failure && (
        <p>
          Everything listed here was already written to Anki and is not undone.
          After a timeout, Anki may also have finished the step that stopped.
          Opening the archive again shows notes that were already added as
          blocked.
        </p>
      )}
      <dl>
        {[
          ['Notes', `${result.notesAdded.length} added`],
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
  const [outcome, setOutcome] = useState<{
    fileName: string;
    result: ExchangeImportResult;
  } | null>(null);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState<'reading' | 'importing' | null>(null);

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
        const next = await desktopApi.anki.previewArchiveImport();
        if (next) {
          setPreview(next);
          setOutcome(null);
          setChanged(false);
        }
      } catch (err) {
        // An older plan next to a new error would be misleading.
        setPreview(null);
        setOutcome(null);
        throw err;
      }
    });

  const apply = ({ id, fileName }: ArchivePreview) =>
    run('importing', async () => {
      const answer = await desktopApi.anki.applyArchiveImport(id);
      if (answer.status === 'changed') {
        setPreview(answer.preview);
        setChanged(true);
      } else {
        setPreview(null);
        setOutcome({ fileName, result: answer.result });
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
      <p>
        <button
          className={`lesson-action${preview?.plan.canApply ? '' : ' primary'}`}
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
      {preview?.plan.canApply && (
        <>
          <p>
            <button
              className='lesson-action primary'
              disabled={busy !== null}
              onClick={() => apply(preview)}
            >
              {busy === 'importing'
                ? 'Importing…'
                : `Import ${count(preview.plan.summary.notesToCreate, 'note')} into Anki`}
            </button>
          </p>
          <p className='practice-note'>
            An import cannot be undone here. Keep this app and Anki open until
            it finishes.
          </p>
        </>
      )}
      {outcome && <ImportOutcome {...outcome} />}
    </div>
  );
}
