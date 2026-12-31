import fs from 'node:fs';
import path from 'node:path';
import { assertLessonOutput, writeLessonOutput } from './content-output';
import { readMp3, type Mp3 } from './mp3';

/** Seconds from the start of the recording. */
export interface TimeRange {
  start: number;
  end: number;
}

export interface SplitOptions {
  /** Sound quieter than this counts as silence, in dB below full scale. */
  threshold: number;
  /** Silence shorter than this does not end a part, in seconds. */
  minSilence: number;
  padBefore: number;
  padAfter: number;
  /** Parts of each clip, counting from 1. Default: one clip for each part. */
  clips?: number[][];
}

export interface Clip {
  file: string;
  parts: number[];
  seconds: number;
}

export interface SplitResult {
  parts: TimeRange[];
  clips: Clip[];
}

const WINDOW_SECONDS = 0.01;
const FRAMES_AT_ONCE = 512;

/** Loudness of every 10 ms in dB, of the loudest channel. */
async function measureLoudness({ frames }: Mp3): Promise<number[]> {
  const { MPEGDecoder } = await import('mpg123-decoder');
  // Gapless playback would shift the sound against the frames.
  const decoder = new MPEGDecoder({ enableGapless: false });
  await decoder.ready;
  const loudness: number[] = [];
  let sums: number[] = [];
  let filled = 0;
  try {
    // An hour of sound would take a gigabyte if it were decoded at once.
    for (let i = 0; i < frames.length; i += FRAMES_AT_ONCE) {
      const { channelData, samplesDecoded, sampleRate } = decoder.decodeFrames(
        frames.slice(i, i + FRAMES_AT_ONCE)
      );
      const size = Math.round(sampleRate * WINDOW_SECONDS);
      for (let at = 0; at < samplesDecoded; at++) {
        channelData.forEach((samples, channel) => {
          sums[channel] = (sums[channel] ?? 0) + samples[at] ** 2;
        });
        if (++filled === size) {
          loudness.push(10 * Math.log10(Math.max(...sums) / size + 1e-14));
          sums = [];
          filled = 0;
        }
      }
    }
  } finally {
    decoder.free();
  }
  return loudness;
}

/** The parts of a recording that are not silent. */
export function findParts(
  loudness: number[],
  { threshold, minSilence }: Pick<SplitOptions, 'threshold' | 'minSilence'>
): TimeRange[] {
  const needed = Math.max(1, Math.round(minSilence / WINDOW_SECONDS));
  const parts: TimeRange[] = [];
  let start = -1;
  let last = -1;
  const close = () =>
    parts.push({
      start: start * WINDOW_SECONDS,
      end: (last + 1) * WINDOW_SECONDS,
    });
  loudness.forEach((level, i) => {
    if (level > threshold) {
      if (start < 0) {
        start = i;
      }
      last = i;
    } else if (start >= 0 && i - last >= needed) {
      close();
      start = -1;
    }
  });
  if (start >= 0) {
    close();
  }
  return parts;
}

/** `2+3,4` is one clip of the parts 2 and 3, and one of part 4. */
export function parseClips(text: string): number[][] {
  return text.split(',').map(clip => {
    const parts = clip.split('+').map(part => part.trim());
    if (!parts.every(part => /^[1-9]\d*$/.test(part))) {
      throw new Error(
        `Cannot read the clip "${clip.trim()}". Write parts by number, as in 1+2,3`
      );
    }
    return parts.map(Number);
  });
}

/** What to copy for a clip, in the order it is heard. */
function clipFrames(
  { frames, frameSeconds }: Mp3,
  parts: TimeRange[],
  numbers: number[],
  { padBefore, padAfter }: SplitOptions
): Uint8Array[] {
  const ranges: Array<{ from: number; to: number }> = [];
  for (const [i, number] of numbers.entries()) {
    const part = parts[number - 1];
    // Room around the words, but nothing of the neighboring parts.
    const start = Math.max(part.start - padBefore, parts[number - 2]?.end ?? 0);
    const end = Math.min(part.end + padAfter, parts[number]?.start ?? Infinity);
    const from = Math.floor(start / frameSeconds);
    const to = Math.min(frames.length, Math.ceil(end / frameSeconds));
    const previous = ranges.at(-1);
    // The silence between two parts in a row must not be heard twice.
    if (previous && numbers[i - 1] === number - 1 && from <= previous.to) {
      previous.to = Math.max(previous.to, to);
    } else {
      ranges.push({ from, to });
    }
  }
  return ranges.flatMap(({ from, to }) => frames.slice(from, to));
}

/**
 * Finds the spoken parts of an MP3 file and saves them as clips, copied without
 * encoding them again. With `preview` it writes nothing. No clip is written if
 * one of them would replace a file, unless `force` is given.
 */
export async function splitAudio(
  filePath: string,
  outputDir: string,
  options: SplitOptions & { preview?: boolean; force?: boolean }
): Promise<SplitResult> {
  const mp3 = readMp3(fs.readFileSync(filePath));
  const parts = findParts(await measureLoudness(mp3), options);
  if (parts.length === 0) {
    throw new Error(
      `Everything is quieter than ${options.threshold} dB. Try a lower --threshold`
    );
  }
  const wanted = options.clips ?? parts.map((_, i) => [i + 1]);
  const unknown = wanted.flat().find(number => number > parts.length);
  if (unknown !== undefined) {
    throw new Error(`There is no part ${unknown}: found ${parts.length}`);
  }

  const name = path.basename(filePath, path.extname(filePath));
  const digits = Math.max(2, String(wanted.length).length);
  const clips = wanted.map((numbers, i) => {
    const frames = clipFrames(mp3, parts, numbers, options);
    return {
      file: path.join(
        path.resolve(outputDir),
        `${name}-${String(i + 1).padStart(digits, '0')}.mp3`
      ),
      parts: numbers,
      seconds: frames.length * mp3.frameSeconds,
      frames,
    };
  });
  if (!options.preview) {
    const force = options.force === true;
    const input = fs.realpathSync(filePath);
    clips.forEach(({ file }) => assertLessonOutput(file, [input], force));
    fs.mkdirSync(outputDir, { recursive: true });
    clips.forEach(({ file, frames }) =>
      writeLessonOutput(file, Buffer.concat(frames), force)
    );
  }
  return {
    parts,
    clips: clips.map(({ file, parts: numbers, seconds }) => ({
      file,
      parts: numbers,
      seconds,
    })),
  };
}

export function formatSplit({ parts, clips }: SplitResult, preview: boolean) {
  const time = (seconds: number) => seconds.toFixed(2).padStart(8);
  const lines = ['Part    Start      End   Length'];
  parts.forEach(({ start, end }, i) =>
    lines.push(
      `${String(i + 1).padStart(4)} ${time(start)} ${time(end)} ${time(end - start)}`
    )
  );
  lines.push('', preview ? 'Clips (nothing was written):' : 'Clips:');
  for (const { file, parts: numbers, seconds } of clips) {
    lines.push(
      `  ${preview ? path.basename(file) : file}: part ${numbers.join('+')}, ${seconds.toFixed(2)} s`
    );
  }
  return lines.join('\n');
}
