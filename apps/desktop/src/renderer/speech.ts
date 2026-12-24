import type { CardSpeech } from './types';

/** What Anki reads aloud of a card's HTML. */
export function speechText(html: string): string {
  const spaced = html.replace(/<\/?(?:br|div|li|p)\b/gi, ' $&');
  const { body } = new DOMParser().parseFromString(spaced, 'text/html');
  body.querySelectorAll('script, style').forEach(el => el.remove());
  return (
    (body.textContent ?? '')
      // Anki reads the names of sound files, which helps nobody.
      .replace(/\[sound:[^\]]+\]/g, ' ')
      .replaceAll('[...]', ' blank ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** The installed voices. Webviews may only load them after the first request. */
async function installedVoices(): Promise<SpeechSynthesisVoice[]> {
  if (speechSynthesis.getVoices().length === 0) {
    await new Promise(resolve => {
      speechSynthesis.addEventListener('voiceschanged', resolve, {
        once: true,
      });
      setTimeout(resolve, 1000);
    });
  }
  // Others send the text to an online service.
  return speechSynthesis.getVoices().filter(voice => voice.localService);
}

/** `Apple_Samantha` and `Microsoft_Haruka` are "Samantha" and "Microsoft Haruka …". */
function isNamed(voice: SpeechSynthesisVoice, name: string): boolean {
  return voice.name
    .replaceAll(' ', '_')
    .startsWith(name.replace(/^Apple_/, ''));
}

function chooseVoice(
  voices: SpeechSynthesisVoice[],
  { lang, voices: names }: CardSpeech
): SpeechSynthesisVoice | undefined {
  const tag = (value: string) => value.replaceAll('_', '-').toLowerCase();
  const language = (value: string) => tag(value).split('-')[0];
  const speaking = voices.filter(v => language(v.lang) === language(lang));
  for (const name of names) {
    const named = speaking.find(voice => isNamed(voice, name));
    if (named) {
      return named;
    }
  }
  return speaking.find(v => tag(v.lang) === tag(lang)) ?? speaking[0];
}

/** Reads a text aloud; ends early when aborted. */
export async function speak(
  speech: CardSpeech,
  signal: AbortSignal
): Promise<void> {
  const text = speechText(speech.html);
  if (!text) {
    return;
  }
  // WebKitGTK has no speech.
  if (!('speechSynthesis' in window)) {
    throw new Error('This system cannot read cards aloud.');
  }
  const voice = chooseVoice(await installedVoices(), speech);
  if (signal.aborted) {
    return;
  }
  if (!voice) {
    throw new Error(`No voice for "${speech.lang}" is installed.`);
  }
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = speech.speed;
  const cancel = () => speechSynthesis.cancel();
  signal.addEventListener('abort', cancel);
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => resolve());
      utterance.onend = () => resolve();
      utterance.onerror = ({ error }) => {
        // The webview wants a click first; the button is there for that.
        if (error === 'not-allowed') {
          resolve();
        } else {
          reject(new Error(`The text could not be read aloud (${error}).`));
        }
      };
      speechSynthesis.speak(utterance);
    });
  } finally {
    // The next sound may share the signal.
    signal.removeEventListener('abort', cancel);
  }
}
