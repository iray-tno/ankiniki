import React, { useCallback, useEffect, useRef, useState } from 'react';
import { soundLabel, type CardSound } from '../cardSounds';
import type { ReadMedia } from '../cardDocument';
import { speak, speechText } from '../speech';
import type { SoundSource } from '../types';

/** Plays a media file; ends early when aborted. */
async function playFile(
  name: string,
  readMedia: ReadMedia,
  signal: AbortSignal
): Promise<void> {
  const data = await readMedia(name);
  if (signal.aborted) {
    return;
  }
  if (!data) {
    throw new Error(`"${name}" is missing.`);
  }
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes]));
  const audio = new Audio(url);
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => resolve());
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error(`"${name}" cannot be played.`));
      audio.play().catch(err => {
        // The webview wants a click first; the button is there for that.
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          resolve();
        } else {
          reject(new Error(`"${name}" cannot be played.`));
        }
      });
    });
  } finally {
    audio.pause();
    URL.revokeObjectURL(url);
  }
}

function describe(source: SoundSource): string {
  if (source === null) {
    return 'This audio is only available in Anki.';
  }
  return typeof source === 'string' ? source : speechText(source.html);
}

interface CardAudioProps {
  sounds: CardSound[];
  autoplay: boolean;
  /** Must stay the same function while mounted. */
  readMedia: ReadMedia;
}

/**
 * Buttons for the audio of the shown side. They are outside the card's frame,
 * where nothing can run. Mount a new one for every side shown.
 */
export function CardAudio({ sounds, autoplay, readMedia }: CardAudioProps) {
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const player = useRef<AbortController>(undefined);
  const initial = useRef(sounds);

  const play = useCallback(
    async (list: CardSound[]) => {
      player.current?.abort();
      const { signal } = (player.current = new AbortController());
      setError(null);
      for (const { mark, source } of list) {
        if (source === null) {
          continue;
        }
        setPlaying(mark);
        try {
          await (typeof source === 'string'
            ? playFile(source, readMedia, signal)
            : speak(source, signal));
        } catch (err) {
          if (!signal.aborted) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }
        if (signal.aborted) {
          return;
        }
      }
      setPlaying(null);
    },
    [readMedia]
  );

  useEffect(() => {
    if (autoplay) {
      play(initial.current.filter(sound => sound.own));
    }
    return () => player.current?.abort();
  }, [autoplay, play]);

  if (sounds.length === 0) {
    return null;
  }
  return (
    <div className='card-audio'>
      {sounds.map((sound, index) => {
        const label = soundLabel(index, sounds.length);
        const active = playing === sound.mark;
        return (
          <button
            key={sound.mark}
            disabled={sound.source === null}
            title={describe(sound.source)}
            onClick={() => {
              if (active) {
                player.current?.abort();
                setPlaying(null);
              } else {
                play([sound]);
              }
            }}
          >
            {label} {active ? 'Stop' : 'Play'}
          </button>
        );
      })}
      {error && <p role='alert'>{error}</p>}
      <style>{`
        .card-audio {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: center;
          gap: 0.5rem;
          margin-bottom: 1.5rem;
        }

        .card-audio button {
          padding: 0.375rem 0.75rem;
          border: 1px solid var(--border-color);
          border-radius: var(--radius-md);
          background-color: var(--bg-secondary);
          color: var(--text-primary);
          cursor: pointer;
        }

        .card-audio button:disabled { opacity: 0.5; cursor: default; }
        .card-audio p { width: 100%; text-align: center; }
      `}</style>
    </div>
  );
}
