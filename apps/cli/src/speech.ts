import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { decodeMp3, readMp3 } from './mp3';

export interface SpeechOptions {
  /** A Whisper model on Hugging Face, in ONNX format. */
  model: string;
  /** Language spoken in the clips, such as `en`. */
  language: string;
  threads: number;
  /** Holds the speech package and the downloaded models. */
  speechDir?: string;
}

/** Gives the text of an MP3 clip. */
export type Transcribe = (mp3: Uint8Array) => Promise<string>;

const SPEECH_PACKAGE = '@huggingface/transformers';
const SPEECH_PACKAGE_VERSION = '4.4.0';
const SAMPLE_RATE = 16000;
/** Whisper hears 30 seconds at a time. */
const MAX_SECONDS = 30;

type Recognizer = (
  samples: Float32Array,
  options: { language: string; task: 'transcribe' }
) => Promise<{ text: string }>;
interface SpeechPackage {
  env: { cacheDir: string };
  pipeline: (
    task: 'automatic-speech-recognition',
    model: string,
    options: object
  ) => Promise<Recognizer>;
}

export const defaultSpeechDir = () =>
  path.join(os.homedir(), '.ankiniki', 'speech');

/** One channel at the sample rate the model was trained on. */
export async function speechSamples(bytes: Uint8Array): Promise<Float32Array> {
  const mp3 = readMp3(bytes);
  const seconds = mp3.frames.length * mp3.frameSeconds;
  if (seconds > MAX_SECONDS) {
    throw new Error(
      `It is ${Math.round(seconds)} seconds long; the limit is ${MAX_SECONDS}. Cut it with "content split-audio" first`
    );
  }
  const pieces: Float32Array[] = [];
  let sampleRate = SAMPLE_RATE;
  for await (const decoded of decodeMp3(mp3)) {
    sampleRate = decoded.sampleRate;
    const { channelData } = decoded;
    pieces.push(
      channelData[0].map(
        (_, i) =>
          channelData.reduce((sum, channel) => sum + channel[i], 0) /
          channelData.length
      )
    );
  }
  const source = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
  let filled = 0;
  for (const piece of pieces) {
    source.set(piece, filled);
    filled += piece.length;
  }
  // The mean of the samples in between keeps high tones from turning into noise.
  const step = sampleRate / SAMPLE_RATE;
  return Float32Array.from(
    { length: Math.floor(source.length / step) },
    (_, i) => {
      const from = Math.floor(i * step);
      const to = Math.max(from + 1, Math.floor((i + 1) * step));
      const part = source.subarray(from, to);
      return part.reduce((sum, sample) => sum + sample, 0) / part.length;
    }
  );
}

/**
 * The package brings about 300 MB of native code, so it is not part of the CLI.
 * Whoever wants speech recognition installs it into a folder of its own.
 */
function loadSpeechPackage(speechDir: string): SpeechPackage {
  const require = createRequire(path.join(speechDir, 'package.json'));
  try {
    require.resolve(SPEECH_PACKAGE);
  } catch {
    throw new Error(
      `Speech recognition is not installed. Install it once (about 300 MB):\n  npm install --prefix "${speechDir}" ${SPEECH_PACKAGE}@${SPEECH_PACKAGE_VERSION}`
    );
  }
  return require(SPEECH_PACKAGE) as SpeechPackage;
}

/** Speech recognition on this computer. Clips are never sent anywhere. */
export async function localTranscriber(
  { model, language, threads, speechDir = defaultSpeechDir() }: SpeechOptions,
  log: (message: string) => void
): Promise<Transcribe> {
  const { env, pipeline } = loadSpeechPackage(path.resolve(speechDir));
  const cacheDir = path.join(path.resolve(speechDir), 'models');
  env.cacheDir = cacheDir;
  const load = (localOnly: boolean) =>
    pipeline('automatic-speech-recognition', model, {
      dtype: 'q8',
      device: 'cpu',
      local_files_only: localOnly,
      session_options: {
        intraOpNumThreads: threads,
        interOpNumThreads: 1,
      },
    });
  let recognizer: Recognizer;
  try {
    // Once the model is here, nothing is asked of the network.
    recognizer = await load(true);
  } catch {
    log(
      `Downloading the model ${model} from huggingface.co to ${cacheDir}. This happens once (whisper-small: about 250 MB). Your clips stay on this computer.`
    );
    fs.mkdirSync(cacheDir, { recursive: true });
    recognizer = await load(false);
  }
  return async mp3 => {
    const { text } = await recognizer(await speechSamples(mp3), {
      language,
      task: 'transcribe',
    });
    return text.replace(/\s+/g, ' ').trim();
  };
}
