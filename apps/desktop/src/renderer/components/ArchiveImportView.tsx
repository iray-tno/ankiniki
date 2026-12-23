import { useState } from 'react';
import type {
  ExchangeImportPlan,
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
      `${s.notesToCreate} new, ${s.notesBlocked} blocked, ${s.cardMoves} ${s.cardMoves === 1 ? 'card' : 'cards'} to move to another deck`,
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
        {plan.canApply && (
          <>
            {' '}
            The desktop only previews. To import, run{' '}
            <code>ankiniki note import &lt;file&gt;.zip</code>.
          </>
        )}
      </p>
    </div>
  );
}

export function ArchiveImportView() {
  const [preview, setPreview] = useState<ArchivePreview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const open = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await desktopApi.anki.previewArchiveImport();
      if (next) {
        setPreview(next);
      }
    } catch (err) {
      // An older plan next to a new error would be misleading.
      setPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className='practice-view'>
      <header>
        <h1>Import preview</h1>
      </header>
      <p>
        Open an exchange archive (<code>.zip</code> from{' '}
        <code>ankiniki export --format archive</code>) to see what importing it
        would change. Anki must be running. Nothing is written.
      </p>
      <p>
        <button
          className='lesson-action primary'
          disabled={busy}
          onClick={open}
        >
          {busy ? 'Reading…' : 'Open archive'}
        </button>
      </p>
      {error && (
        <p role='alert' className='archive-error'>
          {error}
        </p>
      )}
      {preview && <PlanDetails preview={preview} />}
    </div>
  );
}
