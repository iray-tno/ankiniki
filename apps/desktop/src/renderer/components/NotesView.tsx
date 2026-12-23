import { useEffect, useState } from 'react';
import { desktopApi } from '../desktopApi';
import type { AnkiNote, NoteEdit } from '../types';
import '../styles/practice.css';
import '../styles/archive-import.css';
import '../styles/notes.css';

const PAGE_SIZE = 50;

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** Readable text of a field; the raw HTML when it has none, such as an image. */
function preview(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  return body.textContent?.trim() || html;
}

/** Anki separates tags with spaces. */
const splitTags = (text: string) => text.split(/\s+/).filter(Boolean);

interface Draft {
  note: AnkiNote;
  values: string[];
  tags: string;
}

const draftOf = (note: AnkiNote): Draft => ({
  note,
  values: note.fields.map(field => field.value),
  tags: note.tags.join(' '),
});

/** Only what changed, or null. */
function editOf({ note, values, tags }: Draft): NoteEdit | null {
  const edit: NoteEdit = {
    fields: note.fields
      .map(({ name, value }, i) => ({
        name,
        before: value,
        after: values[i],
      }))
      .filter(field => field.before !== field.after),
  };
  const after = splitTags(tags);
  if (after.join(' ') !== note.tags.join(' ')) {
    edit.tags = { before: note.tags, after };
  }
  return edit.fields.length > 0 || edit.tags ? edit : null;
}

interface Results {
  deck: string;
  query: string;
  notes: AnkiNote[];
  /** Where the next page starts. */
  next: number;
  total: number;
}

/** Stays mounted while hidden, so unsaved edits survive a view change. */
export function NotesView({ active }: { active: boolean }) {
  const [decks, setDecks] = useState<string[]>([]);
  const [deck, setDeck] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Results | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(false);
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
        }
      })
      .catch(err => {
        if (current) {
          setError(message(err));
        }
      });
    return () => {
      current = false;
    };
  }, [active]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      await action();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const search = () =>
    run(async () => {
      setResults(null);
      const page = await desktopApi.anki.searchNotes(deck, query, 0, PAGE_SIZE);
      setResults({ deck, query, next: PAGE_SIZE, ...page });
    });

  const showMore = (shown: Results) =>
    run(async () => {
      const page = await desktopApi.anki.searchNotes(
        shown.deck,
        shown.query,
        shown.next,
        PAGE_SIZE
      );
      // Notes added in Anki meanwhile shift the pages.
      const known = new Set(shown.notes.map(note => note.noteId));
      setResults({
        ...shown,
        notes: [
          ...shown.notes,
          ...page.notes.filter(note => !known.has(note.noteId)),
        ],
        next: shown.next + PAGE_SIZE,
        total: page.total,
      });
    });

  const show = (note: AnkiNote) => {
    setDraft(draftOf(note));
    setResults(
      shown =>
        shown && {
          ...shown,
          notes: shown.notes.map(n => (n.noteId === note.noteId ? note : n)),
        }
    );
  };

  const edit = draft && editOf(draft);

  const save = (id: number, changes: NoteEdit) =>
    run(async () => {
      show(await desktopApi.anki.editNote(id, changes));
      setSaved(true);
    });

  const mayDiscard = async () =>
    !edit || (await desktopApi.dialog.confirm('Discard the unsaved changes?'));

  const reload = async (id: number) => {
    if (await mayDiscard()) {
      await run(async () => {
        const { notes } = await desktopApi.anki.searchNotes(
          '',
          `nid:${id}`,
          0,
          1
        );
        if (!notes[0]) {
          throw new Error('This note no longer exists in Anki');
        }
        show(notes[0]);
      });
    }
  };

  const close = async () => {
    if (await mayDiscard()) {
      setDraft(null);
      setSaved(false);
      setError('');
    }
  };

  const alert = error && (
    <p role='alert' className='archive-error'>
      {error}
    </p>
  );

  if (draft) {
    const { note, values, tags } = draft;
    const change = (next: Partial<Draft>) => {
      setSaved(false);
      setDraft({ ...draft, ...next });
    };
    return (
      <div className='practice-view'>
        <header>
          <h1>Edit note</h1>
          <button className='lesson-action' disabled={busy} onClick={close}>
            Back to results
          </button>
        </header>
        <p className='practice-note'>
          {note.modelName} · {note.cards} {note.cards === 1 ? 'card' : 'cards'}{' '}
          · note {note.noteId}
        </p>
        {alert}
        {note.fields.map((field, i) => (
          <p key={field.name} className='note-field'>
            <label htmlFor={`note-field-${i}`}>{field.name}</label>
            <textarea
              id={`note-field-${i}`}
              rows={5}
              spellCheck={false}
              value={values[i]}
              disabled={busy}
              onChange={e =>
                change({
                  values: values.map((v, j) => (j === i ? e.target.value : v)),
                })
              }
            />
          </p>
        ))}
        <p className='note-field'>
          <label htmlFor='note-tags'>Tags (separated by spaces)</label>
          <input
            id='note-tags'
            value={tags}
            disabled={busy}
            onChange={e => change({ tags: e.target.value })}
          />
        </p>
        <p className='archive-form'>
          <button
            className='lesson-action primary'
            disabled={busy || !edit}
            onClick={() => edit && save(note.noteId, edit)}
          >
            {busy ? 'Working…' : 'Save to Anki'}
          </button>
          <button
            className='lesson-action'
            disabled={busy}
            onClick={() => reload(note.noteId)}
          >
            Reload from Anki
          </button>
          {saved && <span role='status'>Saved to Anki.</span>}
        </p>
        <p className='practice-note'>
          Fields are the HTML that Anki stores. A change applies to every card
          of the note, and replaced text cannot be restored from here. New cloze
          numbers add cards; removed ones leave empty cards for Anki’s{' '}
          <em>Empty Cards</em> tool.
        </p>
      </div>
    );
  }

  return (
    <div className='practice-view'>
      <header>
        <h1>Notes</h1>
      </header>
      <form
        className='archive-form'
        onSubmit={e => {
          e.preventDefault();
          search();
        }}
      >
        <label htmlFor='notes-deck'>Deck</label>
        <select
          id='notes-deck'
          value={deck}
          disabled={busy}
          onChange={e => setDeck(e.target.value)}
        >
          <option value=''>All decks</option>
          {decks.map(name => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <input
          type='search'
          aria-label='Search notes'
          placeholder='Words, tag:rust, is:new…'
          value={query}
          disabled={busy}
          onChange={e => setQuery(e.target.value)}
        />
        <button className='lesson-action primary' disabled={busy}>
          {busy ? 'Searching…' : 'Search'}
        </button>
      </form>
      <p className='practice-note'>
        Uses Anki’s own search. Leave it empty to list every note, newest first.
      </p>
      {alert}
      {results && (
        <>
          <p role='status'>
            {results.total === 0
              ? 'No notes match.'
              : `${results.notes.length} of ${results.total} ${results.total === 1 ? 'note' : 'notes'}`}
          </p>
          <ul className='note-list'>
            {results.notes.map(note => (
              <li key={note.noteId}>
                <button
                  className='lesson-action'
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    setDraft(draftOf(note));
                  }}
                >
                  <span>{preview(note.fields[0]?.value ?? '')}</span>
                  <span className='practice-note'>
                    {[note.modelName, ...note.tags].join(' · ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {results.next < results.total && (
            <button
              className='lesson-action'
              disabled={busy}
              onClick={() => showMore(results)}
            >
              Show more
            </button>
          )}
        </>
      )}
    </div>
  );
}
