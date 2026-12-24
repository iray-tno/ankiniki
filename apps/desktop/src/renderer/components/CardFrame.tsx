import { useEffect, useState } from 'react';
import { buildCardDocument, type ReadMedia } from '../cardDocument';
import type { CardSide } from '../cardSounds';
import { useAppearance } from '../theme';
import type { CardContent } from '../types';
import '../styles/card-frame.css';

interface CardFrameProps {
  card: CardContent;
  side: CardSide;
  /** Must stay the same function while a card is shown. */
  readMedia: ReadMedia;
}

/** One side of a card, isolated from the app. */
export function CardFrame({ card, side, readMedia }: CardFrameProps) {
  const appearance = useAppearance();
  const [shown, setShown] = useState<
    Omit<CardFrameProps, 'readMedia'> & { appearance: string; html: string }
  >();

  useEffect(() => {
    let current = true;
    buildCardDocument(card, side, appearance === 'dark', readMedia).then(
      html => {
        if (current) {
          setShown({ card, side, appearance, html });
        }
      }
    );
    return () => {
      current = false;
    };
  }, [card, side, appearance, readMedia]);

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
