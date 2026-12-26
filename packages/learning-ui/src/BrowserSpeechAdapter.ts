import type { SpeechSynthesisAdapter } from '@ankiniki/learning';

function normalizeLangTag(value: string): string {
  return value.replaceAll('_', '-').toLowerCase();
}

function baseLanguage(value: string): string {
  return normalizeLangTag(value).split('-')[0];
}

/**
 * Selects only local on-device voices (`voice.localService === true`) so
 * private lesson sentences are never sent to online TTS services.
 */
function pickLocalVoice(
  voices: SpeechSynthesisVoice[],
  lang: string
): SpeechSynthesisVoice | undefined {
  const local = voices.filter(voice => voice.localService);
  const exact = normalizeLangTag(lang);
  const base = baseLanguage(lang);
  return (
    local.find(voice => normalizeLangTag(voice.lang) === exact) ??
    local.find(voice => baseLanguage(voice.lang) === base)
  );
}

/**
 * Local-only Web Speech API adapter for Web and Tauri WebViews.
 * Reports unsupported runtimes (such as WebKitGTK without speechSynthesis),
 * missing local voices, autoplay/user-gesture blocks (`not-allowed`), and
 * external interruptions explicitly without hiding the answer.
 */
export function createBrowserSpeechAdapter(): SpeechSynthesisAdapter {
  let activeRunId: number | null = null;

  return {
    name: 'browser-local-speech',
    speak(request, listener) {
      let stopped = false;
      let settled = false;
      let voiceTimeout: ReturnType<typeof setTimeout> | null = null;
      let removeVoicesListener: (() => void) | null = null;

      const cleanupVoiceWait = () => {
        if (voiceTimeout !== null) {
          globalThis.clearTimeout(voiceTimeout);
          voiceTimeout = null;
        }
        if (removeVoicesListener) {
          removeVoicesListener();
          removeVoicesListener = null;
        }
      };

      const synth =
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined'
          ? window.speechSynthesis
          : null;

      if (!synth) {
        settled = true;
        listener.onError(request.runId, {
          kind: 'unsupported',
          lang: request.lang,
          message: 'この環境では音声読み上げを利用できません。',
        });
        return { stop: () => {} };
      }

      activeRunId = request.runId;

      const startWithVoices = (voices: SpeechSynthesisVoice[]) => {
        cleanupVoiceWait();
        if (stopped || settled || activeRunId !== request.runId) {
          return;
        }
        const voice = pickLocalVoice(voices, request.lang);
        if (!voice) {
          settled = true;
          listener.onError(request.runId, {
            kind: 'no-voice',
            lang: request.lang,
            message: `${request.lang} に対応するローカル音声がこの端末に見つかりません。`,
          });
          return;
        }

        try {
          synth.cancel();
          const utterance = new SpeechSynthesisUtterance(request.text);
          utterance.voice = voice;
          utterance.lang = voice.lang;
          utterance.rate = request.rate;

          utterance.onstart = () => {
            if (stopped || settled || activeRunId !== request.runId) {
              return;
            }
            listener.onSpeaking?.(request.runId);
          };

          utterance.onend = () => {
            if (stopped || settled || activeRunId !== request.runId) {
              return;
            }
            settled = true;
            if (activeRunId === request.runId) {
              activeRunId = null;
            }
            listener.onEnded(request.runId);
          };

          utterance.onerror = event => {
            if (stopped || settled || activeRunId !== request.runId) {
              return;
            }
            settled = true;
            if (activeRunId === request.runId) {
              activeRunId = null;
            }
            const code = event.error;
            if (code === 'not-allowed') {
              listener.onError(request.runId, {
                kind: 'not-allowed',
                lang: request.lang,
                message:
                  'ブラウザの制限により自動読み上げできませんでした。ボタンから再生できます。',
              });
              return;
            }
            if (code === 'interrupted' || code === 'canceled') {
              listener.onInterrupted(
                request.runId,
                '音声読み上げが中断されました。'
              );
              return;
            }
            listener.onError(request.runId, {
              kind: 'synthesis-failed',
              lang: request.lang,
              message: `音声を読み上げられませんでした（${code || 'error'}）。`,
            });
          };

          synth.speak(utterance);
        } catch (cause) {
          if (stopped || settled) {
            return;
          }
          settled = true;
          if (activeRunId === request.runId) {
            activeRunId = null;
          }
          listener.onError(request.runId, {
            kind: 'synthesis-failed',
            lang: request.lang,
            message:
              cause instanceof Error
                ? cause.message
                : '音声を読み上げられませんでした。',
          });
        }
      };

      const initialVoices = synth.getVoices();
      if (initialVoices.length > 0) {
        startWithVoices(initialVoices);
      } else {
        // Webviews often populate getVoices() asynchronously after the first query.
        const onVoicesChanged = () => startWithVoices(synth.getVoices());
        if (typeof synth.addEventListener === 'function') {
          synth.addEventListener('voiceschanged', onVoicesChanged, {
            once: true,
          });
          removeVoicesListener = () =>
            synth.removeEventListener('voiceschanged', onVoicesChanged);
        }
        voiceTimeout = globalThis.setTimeout(
          () => startWithVoices(synth.getVoices()),
          1000
        );
      }

      return {
        stop: () => {
          stopped = true;
          settled = true;
          cleanupVoiceWait();
          if (activeRunId === request.runId) {
            activeRunId = null;
            try {
              synth.cancel();
            } catch {
              // Ignore teardown cancellation errors in restricted webviews.
            }
          }
        },
      };
    },
  };
}
