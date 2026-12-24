import React, { useEffect, useState } from 'react';
import { desktopApi } from '../desktopApi';
import type { DeckBackup } from '../types';
import { BackupList } from './BackupList';
import { RestoreBackup } from './RestoreBackup';

interface DeckListProps {
  onSelectDeck: (deckName: string) => void;
  onStudy: (deckName: string) => void;
  onPractice: () => void;
}

export function DeckList({ onSelectDeck, onStudy, onPractice }: DeckListProps) {
  const [decks, setDecks] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newDeckName, setNewDeckName] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [backingUp, setBackingUp] = useState<string | null>(null);
  const [backups, setBackups] = useState<DeckBackup[]>([]);
  const [backupError, setBackupError] = useState<string | null>(null);

  useEffect(() => {
    loadDecks();
  }, []);

  const loadDecks = async () => {
    try {
      setLoading(true);
      setError(null);
      setDecks(await desktopApi.anki.listDecks());
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to load decks. Make sure Anki is running with AnkiConnect.'
      );
    } finally {
      setLoading(false);
    }
  };

  /** Without the loading screen, which would drop the result just shown. */
  const refreshDecks = () =>
    desktopApi.anki.listDecks().then(setDecks, () => undefined);

  const createDeck = async () => {
    if (!newDeckName.trim()) {
      return;
    }
    try {
      await desktopApi.anki.createDeck(newDeckName.trim());
      setNewDeckName('');
      setShowCreateForm(false);
      await loadDecks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create deck');
    }
  };

  const deleteDeck = async (name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (
      !(await desktopApi.dialog.confirm(
        `Delete deck "${name}"? This cannot be undone.`
      ))
    ) {
      return;
    }
    try {
      await desktopApi.anki.deleteDeck(name, false);
      await loadDecks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete deck');
    }
  };

  const backUp = async (name: string) => {
    setBackingUp(name);
    setBackupError(null);
    try {
      setBackups((await desktopApi.anki.backUpDeck(name)) ?? []);
    } catch (err) {
      setBackups([]);
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackingUp(null);
    }
  };

  if (loading) {
    return (
      <div className='deck-list loading'>
        <div className='loading-spinner'>Loading decks...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className='practice-view'>
        <div className='lesson-panel'>
          <h2>Anki decks unavailable</h2>
          <p>{error}</p>
          <div className='lesson-actions'>
            <button onClick={loadDecks} className='lesson-action'>
              Retry
            </button>
            <button onClick={onPractice} className='lesson-action primary'>
              Practice offline
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className='deck-list'>
      <header className='deck-list-header'>
        <h1>Your Decks</h1>
        <button
          className='create-deck-button'
          onClick={() => setShowCreateForm(true)}
        >
          + New Deck
        </button>
      </header>

      {showCreateForm && (
        <div className='create-form'>
          <input
            type='text'
            value={newDeckName}
            onChange={e => setNewDeckName(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && createDeck()}
            placeholder='Enter deck name...'
            className='deck-name-input'
            autoFocus
          />
          <div className='form-actions'>
            <button onClick={createDeck} className='confirm-button'>
              Create
            </button>
            <button
              onClick={() => {
                setShowCreateForm(false);
                setNewDeckName('');
              }}
              className='cancel-button'
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {backups.length > 0 && <BackupList backups={backups} />}
      {backupError && (
        <p role='alert' className='backup-error'>
          The backup failed. {backupError}
        </p>
      )}

      <RestoreBackup onRestored={refreshDecks} />

      {decks.length === 0 ? (
        <p className='empty-state'>
          No decks found. Create one above or open Anki to add decks.
        </p>
      ) : (
        <div className='decks-grid'>
          {decks.map(name => (
            <div
              key={name}
              className='deck-card'
              onClick={() => onSelectDeck(name)}
            >
              <h3 className='deck-name'>{name}</h3>
              <div className='deck-actions'>
                <button
                  className='study-button'
                  onClick={e => {
                    e.stopPropagation();
                    onStudy(name);
                  }}
                >
                  Study
                </button>
                <button
                  className='study-button'
                  disabled={backingUp !== null}
                  onClick={e => {
                    e.stopPropagation();
                    backUp(name);
                  }}
                >
                  {backingUp === name ? 'Backing up…' : 'Back up'}
                </button>
                <button
                  className='delete-button'
                  onClick={e => deleteDeck(name, e)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <style>{`
        .deck-list {
          padding: 2rem;
          height: 100%;
          overflow: auto;
        }

        .deck-list.loading {
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .loading-spinner {
          font-size: 1.125rem;
          color: var(--text-secondary);
        }

        .deck-list-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 2rem;
        }

        .deck-list-header h1 {
          font-size: 2rem;
          font-weight: bold;
          color: var(--text-primary);
        }

        .create-deck-button {
          padding: 0.5rem 1rem;
          background-color: var(--primary-color);
          color: white;
          border: none;
          border-radius: var(--radius-md);
          cursor: pointer;
          font-weight: 500;
        }

        .create-deck-button:hover {
          background-color: var(--primary-hover);
        }

        .create-form {
          background-color: var(--bg-secondary);
          padding: 1rem;
          border-radius: var(--radius-lg);
          margin-bottom: 2rem;
        }

        .deck-name-input {
          width: 100%;
          padding: 0.75rem;
          border: 1px solid var(--border-color);
          border-radius: var(--radius-md);
          font-size: 1rem;
          margin-bottom: 1rem;
          background-color: var(--bg-primary);
          color: var(--text-primary);
          box-sizing: border-box;
        }

        .form-actions {
          display: flex;
          gap: 0.5rem;
        }

        .confirm-button {
          padding: 0.5rem 1rem;
          background-color: var(--success-color);
          color: white;
          border: none;
          border-radius: var(--radius-md);
          cursor: pointer;
        }

        .cancel-button {
          padding: 0.5rem 1rem;
          background-color: var(--secondary-color);
          color: white;
          border: none;
          border-radius: var(--radius-md);
          cursor: pointer;
        }

        .empty-state {
          color: var(--text-secondary);
          text-align: center;
          padding: 3rem 0;
        }

        .decks-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
          gap: 1rem;
        }

        .deck-card {
          background-color: var(--bg-secondary);
          padding: 1.5rem;
          border-radius: var(--radius-lg);
          border: 1px solid var(--border-color);
          cursor: pointer;
          transition: all 0.2s;
        }

        .deck-card:hover {
          border-color: var(--primary-color);
          box-shadow: var(--shadow-md);
        }

        .deck-name {
          font-size: 1.25rem;
          font-weight: 600;
          color: var(--text-primary);
          margin-bottom: 1rem;
        }

        .deck-actions {
          display: flex;
          gap: 0.5rem;
        }

        .study-button,
        .delete-button {
          padding: 0.375rem 0.75rem;
          border: 1px solid var(--border-color);
          border-radius: var(--radius-md);
          background: var(--bg-primary);
          color: var(--text-primary);
          cursor: pointer;
          font-size: 0.875rem;
        }

        .study-button:hover {
          background-color: var(--primary-color);
          color: white;
          border-color: var(--primary-color);
        }

        .study-button:disabled { opacity: 0.5; cursor: wait; }

        .backup-error {
          margin-bottom: 1.5rem;
          padding: 0.75rem;
          border-left: 3px solid var(--danger-color);
          color: var(--text-primary);
          background-color: var(--bg-secondary);
          overflow-wrap: anywhere;
        }

        .delete-button:hover {
          background-color: var(--danger-color);
          color: white;
          border-color: var(--danger-color);
        }
      `}</style>
    </div>
  );
}
