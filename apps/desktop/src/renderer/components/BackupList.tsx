import type { DeckBackup } from '../types';

/** Where backups were written, and which cards are not in them. */
export function BackupList({ backups }: { backups: DeckBackup[] }) {
  return (
    <div role='status' className='backup-list'>
      <p>
        Backed up with scheduling. Open a file in Anki to restore it; to get
        changed text back, set it to always update notes.
      </p>
      <ul>
        {backups.map(({ deck, path, missingCards }) => (
          <li key={path}>
            {deck}: <code>{path}</code>
            {missingCards > 0 && (
              <p role='alert'>
                Not in this file: {missingCards}{' '}
                {missingCards === 1 ? 'card' : 'cards'} in a filtered deck.
              </p>
            )}
          </li>
        ))}
      </ul>
      <style>{`
        .backup-list {
          margin-bottom: 1.5rem;
          padding: 1rem;
          border-radius: var(--radius-lg);
          background-color: var(--bg-secondary);
          color: var(--text-primary);
          overflow-wrap: anywhere;
        }

        .backup-list ul { margin: 0.5rem 0 0 1.25rem; }
      `}</style>
    </div>
  );
}
