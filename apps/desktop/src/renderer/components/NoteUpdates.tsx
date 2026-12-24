import { useState } from 'react';
import type { NoteUpdate } from '@ankiniki/shared';

const PAGE = 20;

/**
 * Splits both texts into a common start, the part that differs and a common
 * end. Compares characters, not UTF-16 units, so that no emoji is cut.
 */
function split(before: string, after: string) {
  const [a, b] = [Array.from(before), Array.from(after)];
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && a[start] === b[start]) {
    start++;
  }
  let end = 0;
  while (
    end < shorter - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end++;
  }
  const parts = (text: string[]) =>
    [
      text.slice(0, start),
      text.slice(start, text.length - end),
      text.slice(text.length - end),
    ].map(part => part.join(''));
  return { before: parts(a), after: parts(b) };
}

function FieldText({ label, parts }: { label: string; parts: string[] }) {
  const [start, changed, end] = parts;
  const Mark = label === 'Now' ? 'del' : 'ins';
  return (
    <div className='update-text'>
      <span>{label}</span>
      {start || changed || end ? (
        <pre>
          {start}
          {changed && <Mark>{changed}</Mark>}
          {end}
        </pre>
      ) : (
        <em>(empty)</em>
      )}
    </div>
  );
}

/** The text now in Anki, and the text that replaces it. */
export function FieldChanges({
  fields,
  newLabel,
}: {
  fields: NoteUpdate['fields'];
  newLabel: string;
}) {
  return fields.map(({ name, before, after }) => {
    const parts = split(before, after);
    return (
      <div key={name}>
        <strong>{name}</strong>
        <FieldText label='Now' parts={parts.before} />
        <FieldText label={newLabel} parts={parts.after} />
      </div>
    );
  });
}

/** Every change to existing notes, in full. */
export function NoteUpdates({ updates }: { updates: NoteUpdate[] }) {
  const [shown, setShown] = useState(PAGE);
  if (updates.length === 0) {
    return null;
  }
  return (
    <section>
      <h3>Changes to existing notes</h3>
      {updates.slice(0, shown).map(update => (
        <article key={update.noteId} className='note-update'>
          <h4>Note {update.targetNoteId}</h4>
          <p className='practice-note'>
            Found by its {update.matchedBy === 'id' ? 'note ID' : 'first field'}
            .
          </p>
          <FieldChanges fields={update.fields} newLabel='New' />
          {update.tagsToAdd.length > 0 && (
            <p>
              <strong>Tags to add:</strong> {update.tagsToAdd.join(', ')}
            </p>
          )}
        </article>
      ))}
      {updates.length > shown && (
        <p>
          <button
            className='lesson-action'
            onClick={() => setShown(shown + PAGE)}
          >
            Show more ({updates.length - shown} left)
          </button>
        </p>
      )}
    </section>
  );
}
