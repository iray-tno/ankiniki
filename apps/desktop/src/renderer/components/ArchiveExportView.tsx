import { useEffect, useState } from 'react';
import { desktopApi } from '../desktopApi';
import type { ArchiveExport } from '../types';
import '../styles/practice.css';
import '../styles/archive-import.css';

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** Stays mounted while hidden; `active` reloads the decks when shown. */
export function ArchiveExportView({ active }: { active: boolean }) {
  const [decks, setDecks] = useState<string[]>([]);
  const [deck, setDeck] = useState('');
  const [exported, setExported] = useState<ArchiveExport | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!active) {
      return;
    }
    let current = true;
    desktopApi.anki
      .listDecks()
      .then(names => {
        if (current) {
          setDecks(names);
          setDeck(name => (names.includes(name) ? name : ''));
          setError('');
        }
      })
      .catch(err => {
        if (current) {
          setDecks([]);
          setDeck('');
          setError(message(err));
        }
      });
    return () => {
      current = false;
    };
  }, [active]);

  const save = async () => {
    setBusy(true);
    setError('');
    setExported(null);
    try {
      setExported(await desktopApi.anki.exportArchive(deck));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className='practice-view'>
      <header>
        <h1>Export</h1>
      </header>
      <p>
        Save a deck and its subdecks as an exchange archive (<code>.zip</code>)
        with note types, card decks and media. Anki must be running and is only
        read.
      </p>
      <p className='archive-form'>
        <label htmlFor='export-deck'>Deck</label>
        <select
          id='export-deck'
          value={deck}
          disabled={busy}
          onChange={e => setDeck(e.target.value)}
        >
          <option value=''>Select a deck…</option>
          {decks.map(name => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <button
          className='lesson-action primary'
          disabled={busy || !deck}
          onClick={save}
        >
          {busy ? 'Exporting…' : 'Export archive'}
        </button>
      </p>
      {error && (
        <p role='alert' className='archive-error'>
          {error}
        </p>
      )}
      {exported && (
        <p role='status' className='plan-ok'>
          Saved {exported.fileName}: {exported.notes} notes, {exported.cards}{' '}
          cards, {exported.models} note types, {exported.media} media files.
        </p>
      )}
      <p className='practice-note'>
        Cards of the same notes in other decks are included with their own
        decks. Scheduling, review history, note GUIDs and deck options are not
        part of an archive.
      </p>
    </div>
  );
}
