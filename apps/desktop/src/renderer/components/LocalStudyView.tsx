import { useCallback, useEffect, useRef, useState } from 'react';
import { soundsOn } from '../cardSounds';
import { desktopApi } from '../desktopApi';
import type { LocalCard, LocalDeck, LocalStudy, StudyCounts } from '../types';
import { CardAudio } from './CardAudio';
import { CardFrame } from './CardFrame';
import '../styles/practice.css';
import '../styles/local-study.css';

const RATINGS = ['Again', 'Hard', 'Good', 'Easy'] as const;

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

function dueLabel(due: LocalCard['due'][number]): string {
  if ('minutes' in due) {
    return `${due.minutes} min`;
  }
  return `${due.days} day${due.days === 1 ? '' : 's'}`;
}

/** Not `randomUUID`, which some webviews only offer to https pages. */
const newEventId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
    byte.toString(16).padStart(2, '0')
  ).join('');

const leftLabel = ({ new: fresh, learning, review }: StudyCounts) =>
  `${fresh} new, ${learning} learning, ${review} to review`;

function Session({ deck, onClose }: { deck: string; onClose: () => void }) {
  const [study, setStudy] = useState<LocalStudy | null>(null);
  const [showAnswer, setShowAnswer] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  /** Stays the same for one card, so that trying again counts once. */
  const answer = useRef({ event: '', shownAt: 0 });

  const card = study?.card;
  const cardId = card?.cardId;
  const readMedia = useCallback(
    async (name: string) =>
      cardId === undefined ? null : desktopApi.local.media(cardId, name),
    [cardId]
  );

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const next = await desktopApi.local.next(deck);
      answer.current = { event: newEventId(), shownAt: Date.now() };
      setShowAnswer(false);
      setStudy(next);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }, [deck]);

  useEffect(() => {
    load();
  }, [load]);

  const rate = async (rating: 1 | 2 | 3 | 4) => {
    if (!card) {
      return;
    }
    setBusy(true);
    setError('');
    const { event, shownAt } = answer.current;
    try {
      await desktopApi.local.answer(event, card, rating, Date.now() - shownAt);
    } catch (err) {
      setError(message(err));
      setBusy(false);
      return;
    }
    await load();
  };

  const side = showAnswer ? 'answer' : 'question';
  return (
    <div className='local-study'>
      <header>
        <button className='lesson-action' onClick={onClose}>
          Back to the decks
        </button>
        <h1>{deck}</h1>
        {study && <p role='status'>Left today: {leftLabel(study.left)}</p>}
      </header>
      {error && (
        <p role='alert' className='local-error'>
          {error}{' '}
          <button className='lesson-action' disabled={busy} onClick={load}>
            Reload the card
          </button>
        </p>
      )}
      {study && !card && (
        <div className='lesson-panel'>
          <h2>Nothing to study now</h2>
          <p>
            {study.left.learning > 0
              ? 'Cards still in learning come back later today.'
              : 'More cards are due on another day.'}
          </p>
          <button className='lesson-action' disabled={busy} onClick={load}>
            Check again
          </button>
        </div>
      )}
      {card && (
        <>
          <CardFrame card={card} side={side} readMedia={readMedia} />
          <CardAudio
            key={`${card.cardId} ${card.version} ${side}`}
            sounds={soundsOn(card, side, card.sounds)}
            autoplay
            readMedia={readMedia}
          />
          <div className='local-actions'>
            {showAnswer ? (
              RATINGS.map((name, index) => (
                <button
                  key={name}
                  className='lesson-action'
                  disabled={busy}
                  onClick={() => rate((index + 1) as 1 | 2 | 3 | 4)}
                >
                  {name}
                  <small>{dueLabel(card.due[index])}</small>
                </button>
              ))
            ) : (
              <button
                className='lesson-action primary'
                disabled={busy}
                onClick={() => setShowAnswer(true)}
              >
                Show answer
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Decks kept by Ankiniki itself, studied without Anki. */
export function LocalStudyView() {
  const [decks, setDecks] = useState<LocalDeck[] | null>(null);
  const [studying, setStudying] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const run = useCallback(async (work: () => Promise<string | void>) => {
    setBusy(true);
    setStatus('');
    setError('');
    try {
      setStatus((await work()) || '');
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }, []);

  const refresh = async () => setDecks(await desktopApi.local.decks());

  useEffect(() => {
    if (studying === null) {
      // Keeps what `run` last reported; only an error replaces it.
      desktopApi.local.decks().then(setDecks, err => setError(message(err)));
    }
  }, [studying]);

  if (studying !== null) {
    return <Session deck={studying} onClose={() => setStudying(null)} />;
  }

  const add = () =>
    run(async () => {
      const result = await desktopApi.local.import();
      if (!result) {
        return;
      }
      await refresh();
      const { fileName, added, updated, unchanged, older } = result;
      return `${fileName}: ${added} notes added, ${updated} updated, ${unchanged} unchanged${
        older > 0 ? `, ${older} left alone because they are newer here` : ''
      }.`;
    });

  const backUp = () =>
    run(async () => {
      const path = await desktopApi.local.backUp();
      return path ? `Copy saved: ${path}` : undefined;
    });

  return (
    <div className='practice-view'>
      <header>
        <h1>On this computer</h1>
      </header>
      <p>
        Study decks here without Anki. Add an exchange archive (from the Export
        screen or <code>ankiniki export --format archive</code>). Progress here
        and in Anki are separate: neither is sent to the other, and every card
        starts as new.
      </p>
      <p className='lesson-actions'>
        <button className='lesson-action primary' disabled={busy} onClick={add}>
          Add an archive
        </button>
        {decks && decks.length > 0 && (
          <button className='lesson-action' disabled={busy} onClick={backUp}>
            Save a copy
          </button>
        )}
      </p>
      {status && (
        <p role='status' className='local-status'>
          {status}
        </p>
      )}
      {error && (
        <p role='alert' className='local-error'>
          {error}
        </p>
      )}
      {decks?.length === 0 && <p>No decks yet.</p>}
      {decks && decks.length > 0 && (
        <ul className='local-decks'>
          {decks.map(deck => {
            const depth = deck.name.split('::').length - 1;
            return (
              <li key={deck.name} style={{ paddingLeft: `${depth * 1.5}rem` }}>
                <div>
                  <strong title={deck.name}>
                    {deck.name.split('::').pop()}
                  </strong>
                  <span>
                    {deck.cards} card{deck.cards === 1 ? '' : 's'}; today{' '}
                    {leftLabel(deck)}
                  </span>
                </div>
                <button
                  className='lesson-action'
                  aria-label={`Study ${deck.name}`}
                  onClick={() => setStudying(deck.name)}
                >
                  Study
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
