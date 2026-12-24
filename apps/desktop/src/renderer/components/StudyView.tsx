import React, { useCallback, useEffect, useState } from 'react';
import { buildCardDocument } from '../cardDocument';
import { soundsOn, type CardSide } from '../cardSounds';
import { desktopApi } from '../desktopApi';
import { nextCard, type QueuedCard } from '../studyQueue';
import { useAppearance } from '../theme';
import type { AnkiCardInfo, StudyCards } from '../types';
import { CardAudio } from './CardAudio';

interface StudyViewProps {
  selectedDeck: string | null;
}

interface CardFrameProps {
  card: AnkiCardInfo;
  side: CardSide;
}

/** One side of a card, isolated from the app. */
function CardFrame({ card, side }: CardFrameProps) {
  const appearance = useAppearance();
  const [shown, setShown] = useState<
    CardFrameProps & { appearance: string; html: string }
  >();

  useEffect(() => {
    let current = true;
    buildCardDocument(
      card,
      side,
      appearance === 'dark',
      desktopApi.anki.cardMedia
    ).then(html => {
      if (current) {
        setShown({ card, side, appearance, html });
      }
    });
    return () => {
      current = false;
    };
  }, [card, side, appearance]);

  // Never show the previous card's answer while this one is prepared. This also
  // makes every frame a new one: Chromium leaves a frame blank when its document
  // is replaced while the previous one is still loading.
  if (
    shown?.card !== card ||
    shown.side !== side ||
    shown.appearance !== appearance
  ) {
    return <div className={`card-frame ${appearance}`} />;
  }
  return (
    <iframe
      className={`card-frame ${appearance}`}
      title={side === 'question' ? 'Question' : 'Answer'}
      sandbox=''
      srcDoc={shown.html}
    />
  );
}

export function StudyView({ selectedDeck }: StudyViewProps) {
  const [queue, setQueue] = useState<QueuedCard[]>([]);
  const [current, setCurrent] = useState<QueuedCard>();
  const [available, setAvailable] = useState({ due: 0, new: 0 });
  const [sounds, setSounds] = useState<StudyCards['sounds']>({});
  const [showAnswer, setShowAnswer] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answering, setAnswering] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [sessionStats, setSessionStats] = useState({ studied: 0, correct: 0 });

  const loadCards = useCallback(async () => {
    if (!selectedDeck) {
      return;
    }
    setLoading(true);
    setError(null);
    setShowAnswer(false);
    setAnswerError(null);
    setSessionStats({ studied: 0, correct: 0 });
    try {
      const { studySessionSize } = await desktopApi.settings.get();
      const study = await desktopApi.anki.studyCards(
        selectedDeck,
        studySessionSize
      );
      setAvailable({ due: study.due, new: study.new });
      setSounds(study.sounds);
      const loaded = study.cards
        // Anki answers `{}` for a card deleted meanwhile.
        .filter(card => card.cardId)
        .map(card => ({
          card,
          dueAt: card.queue === 1 ? card.due * 1000 : undefined,
        }));
      setQueue(loaded);
      setCurrent(nextCard(loaded, Date.now()));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load cards.');
    } finally {
      setLoading(false);
    }
  }, [selectedDeck]);

  useEffect(() => {
    loadCards();
  }, [loadCards]);

  const handleAnswer = async (ease: 1 | 2 | 3 | 4) => {
    if (!current) {
      return;
    }
    setAnswering(true);
    setAnswerError(null);
    let dueAt: number | null;
    try {
      dueAt = await desktopApi.anki.answerCard(current.card.cardId, ease);
    } catch (err) {
      setAnswerError(err instanceof Error ? err.message : String(err));
      return;
    } finally {
      setAnswering(false);
    }

    setSessionStats(prev => ({
      studied: prev.studied + 1,
      correct: prev.correct + (ease >= 3 ? 1 : 0),
    }));

    // No longer new, and a new object so that the frame starts over.
    advance(
      dueAt === null ? [] : [{ card: { ...current.card, type: 1 }, dueAt }]
    );
  };

  /** Moves on, putting the current card back only when it is given. */
  const advance = (returning: QueuedCard[] = []) => {
    const rest = queue.filter(entry => entry !== current).concat(returning);
    setQueue(rest);
    setCurrent(nextCard(rest, Date.now()));
    setAnswerError(null);
    setShowAnswer(false);
  };

  if (!selectedDeck) {
    return (
      <div className='study-view no-deck'>
        <div className='message'>
          <h2>Select a deck to study</h2>
          <p>Choose a deck from the sidebar to start your study session.</p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className='study-view no-deck'>
        <div className='message'>
          <h2>Loading cards…</h2>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className='study-view no-deck'>
        <div className='message'>
          <h2>Error</h2>
          <p>{error}</p>
          <button className='show-answer-button' onClick={loadCards}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!current) {
    const { studied, correct } = sessionStats;
    return (
      <div className='study-view no-deck'>
        <div className='message'>
          <h2>{studied === 0 ? 'No cards to study' : 'Session complete!'}</h2>
          <p>
            {studied === 0
              ? 'Nothing is due in this deck, and no new cards are left for today.'
              : `${studied} answer${studied !== 1 ? 's' : ''}, ${correct} correct.`}
          </p>
          {queue.length > 0 && (
            <p>Still learning, due later today: {queue.length}.</p>
          )}
          <button className='show-answer-button' onClick={loadCards}>
            Reload
          </button>
        </div>
      </div>
    );
  }

  const side = showAnswer ? 'answer' : 'question';
  const { cardId } = current.card;
  return (
    <div className='study-view'>
      <header className='study-header'>
        <div className='study-info'>
          <h1>Studying: {selectedDeck}</h1>
          <div className='progress'>
            Cards left: {queue.length}
            {current.card.type === 0 && <span className='new-card'>New</span>}
          </div>
        </div>
        <div className='session-stats'>
          <span>
            Today: {available.due} due, {available.new} new
          </span>
          <span>Studied: {sessionStats.studied}</span>
          <span>Correct: {sessionStats.correct}</span>
        </div>
      </header>

      <div className='study-content'>
        <CardFrame card={current.card} side={side} />
        <CardAudio
          key={`${cardId} ${side}`}
          sounds={soundsOn(current.card, side, sounds[cardId])}
          autoplay={sounds[cardId]?.autoplay ?? false}
        />

        {answerError && (
          <div role='alert' className='answer-error'>
            <p>The answer may not have been recorded. {answerError}</p>
            <button onClick={() => advance()}>Skip this card</button>
          </div>
        )}

        <div className='study-actions'>
          {!showAnswer ? (
            <button
              className='show-answer-button'
              onClick={() => setShowAnswer(true)}
            >
              Show Answer
            </button>
          ) : (
            <div className='difficulty-buttons'>
              <button
                className='difficulty-button again'
                disabled={answering}
                onClick={() => handleAnswer(1)}
              >
                Again
              </button>
              <button
                className='difficulty-button hard'
                disabled={answering}
                onClick={() => handleAnswer(2)}
              >
                Hard
              </button>
              <button
                className='difficulty-button good'
                disabled={answering}
                onClick={() => handleAnswer(3)}
              >
                Good
              </button>
              <button
                className='difficulty-button easy'
                disabled={answering}
                onClick={() => handleAnswer(4)}
              >
                Easy
              </button>
            </div>
          )}
        </div>
      </div>

      <style>{`
        .study-view {
          padding: 2rem;
          height: 100%;
          overflow: auto;
          display: flex;
          flex-direction: column;
        }

        .study-view.no-deck {
          align-items: center;
          justify-content: center;
        }

        .message {
          text-align: center;
        }

        .message h2 {
          color: var(--text-secondary);
          margin-bottom: 1rem;
        }

        .message p {
          color: var(--text-tertiary);
          margin-bottom: 1.5rem;
        }

        .study-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 1.5rem;
        }

        .study-info h1 {
          font-size: 2rem;
          font-weight: bold;
          color: var(--text-primary);
          margin-bottom: 0.5rem;
        }

        .progress {
          color: var(--text-secondary);
          font-size: 1rem;
        }

        .new-card {
          margin-left: 0.75rem;
          padding: 0.125rem 0.5rem;
          border: 1px solid currentColor;
          border-radius: var(--radius-sm);
          font-size: 0.875rem;
        }

        .answer-error {
          margin-bottom: 1.5rem;
          padding: 0.75rem;
          border-left: 3px solid var(--danger-color);
          background-color: var(--bg-secondary);
        }

        .answer-error button {
          margin-top: 0.5rem;
          text-decoration: underline;
        }

        .session-stats {
          display: flex;
          gap: 2rem;
          color: var(--text-secondary);
        }

        .study-content {
          flex: 1;
          display: flex;
          flex-direction: column;
          width: 100%;
          max-width: 800px;
          margin: 0 auto;
        }

        .card-frame {
          flex: 1;
          min-height: 16rem;
          margin-bottom: 1.5rem;
          background-color: white;
          border: 1px solid var(--border-color);
          border-radius: var(--radius-lg);
          box-shadow: var(--shadow-lg);
        }

        .card-frame.dark { background-color: #2c2c2c; }

        .study-actions {
          display: flex;
          justify-content: center;
        }

        .show-answer-button {
          padding: 1rem 2rem;
          background-color: var(--primary-color);
          color: white;
          border: none;
          border-radius: var(--radius-md);
          cursor: pointer;
          font-size: 1.125rem;
          font-weight: 500;
        }

        .show-answer-button:hover {
          background-color: var(--primary-hover);
        }

        .difficulty-buttons {
          display: flex;
          gap: 1rem;
        }

        .difficulty-button {
          padding: 0.75rem 1.5rem;
          border: none;
          border-radius: var(--radius-md);
          cursor: pointer;
          font-weight: 500;
          min-width: 80px;
        }

        .difficulty-button.again { background-color: var(--danger-color); color: white; }
        .difficulty-button.hard  { background-color: var(--warning-color); color: white; }
        .difficulty-button.good  { background-color: var(--success-color); color: white; }
        .difficulty-button.easy  { background-color: var(--secondary-color); color: white; }

        .difficulty-button:hover { opacity: 0.9; }
        .difficulty-button:disabled { opacity: 0.5; cursor: wait; }
      `}</style>
    </div>
  );
}
