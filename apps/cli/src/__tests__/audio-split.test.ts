import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  findParts,
  parseClips,
  splitAudio,
  type SplitOptions,
} from '../audio-split';
import { readMp3 } from '../mp3';

// Three tones over a quiet hum, at 0.5–1.1, 2.1–2.6 and 3.1–3.9 s. In the
// stereo file only the right channel has the tones.
const MONO = path.join(__dirname, 'audio', 'tones-22k-mono.mp3');
const STEREO = path.join(__dirname, 'audio', 'tones-44k-stereo.mp3');
const OPTIONS: SplitOptions = {
  threshold: -42,
  minSilence: 0.4,
  padBefore: 0.3,
  padAfter: 0.4,
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-split-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('splitting a recording', () => {
  it.each([MONO, STEREO])('finds the spoken parts of %s', async file => {
    const { parts } = await splitAudio(file, dir, {
      ...OPTIONS,
      preview: true,
    });
    expect(parts).toHaveLength(3);
    // Encoding delays the sound by up to 0.06 s.
    [0.5, 2.1, 3.1].forEach((start, i) => {
      expect(parts[i].start - start).toBeGreaterThanOrEqual(0);
      expect(parts[i].start - start).toBeLessThan(0.07);
    });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.each([MONO, STEREO])('writes clips that hold one part of %s', async f => {
    const out = path.join(dir, 'new', 'clips');
    const { parts, clips } = await splitAudio(f, out, OPTIONS);
    expect(fs.readdirSync(out)).toEqual(
      clips.map(clip => path.basename(clip.file))
    );
    for (const [i, clip] of clips.entries()) {
      const again = await splitAudio(clip.file, dir, {
        ...OPTIONS,
        preview: true,
      });
      expect(again.parts).toHaveLength(1);
      const [part] = again.parts;
      const length = parts[i].end - parts[i].start;
      expect(part.end - part.start).toBeCloseTo(length, 1);
      expect(part.start).toBeGreaterThan(0.2);
      expect(clip.seconds - part.end).toBeGreaterThan(0.3);
    }
  });

  it('copies the sound without changing it', async () => {
    const { clips } = await splitAudio(MONO, dir, OPTIONS);
    const source = fs.readFileSync(MONO);
    for (const { file } of clips) {
      expect(source.includes(fs.readFileSync(file))).toBe(true);
    }
  });

  it('joins parts into one clip, in the order asked for', async () => {
    const lengths = async (clips: number[][]) => {
      const { clips: written } = await splitAudio(MONO, dir, {
        ...OPTIONS,
        clips,
        force: true,
      });
      const found = await splitAudio(written[0].file, dir, {
        ...OPTIONS,
        preview: true,
      });
      return found.parts.map(({ start, end }) => end - start);
    };
    const [first, second, third] = await lengths([[1, 2, 3]]);
    const swapped = await lengths([[3, 1]]);
    expect(swapped).toHaveLength(2);
    expect(swapped[0]).toBeCloseTo(third, 1);
    expect(swapped[1]).toBeCloseTo(first, 1);
    const twice = await lengths([[2, 2]]);
    expect(twice).toHaveLength(2);
    expect(twice[0]).toBeCloseTo(second, 1);
  });

  it('writes nothing when a clip exists, unless forced', async () => {
    const taken = path.join(dir, 'tones-22k-mono-02.mp3');
    fs.writeFileSync(taken, 'mine');
    await expect(splitAudio(MONO, dir, OPTIONS)).rejects.toThrow('--force');
    expect(fs.readdirSync(dir)).toHaveLength(1);
    expect(fs.readFileSync(taken, 'utf8')).toBe('mine');
    await splitAudio(MONO, dir, { ...OPTIONS, force: true });
    expect(fs.readdirSync(dir)).toHaveLength(3);
  });

  it('says what is wrong with the input', async () => {
    const split = (file: string, options: Partial<SplitOptions> = {}) =>
      splitAudio(file, dir, { ...OPTIONS, ...options });
    await expect(split(MONO, { threshold: -3 })).rejects.toThrow('quieter');
    await expect(split(MONO, { clips: [[4]] })).rejects.toThrow('no part 4');
    const text = path.join(dir, 'a.mp3');
    fs.writeFileSync(text, 'This is not sound.');
    await expect(split(text)).rejects.toThrow('Only MP3');
  });
});

describe('finding parts', () => {
  const level = (text: string) => [...text].map(c => (c === '#' ? -20 : -60));
  const find = (text: string) =>
    findParts(level(text), { threshold: -42, minSilence: 0.03 }).map(
      ({ start, end }) => [Math.round(start * 100), Math.round(end * 100)]
    );

  it('ends a part only at a long enough silence', () => {
    expect(find('..##..##...#')).toEqual([
      [2, 8],
      [11, 12],
    ]);
    expect(find('#')).toEqual([[0, 1]]);
    expect(find('....')).toEqual([]);
  });
});

describe('the list of clips', () => {
  it('reads joined and single parts', () => {
    expect(parseClips('1+2, 3')).toEqual([[1, 2], [3]]);
  });

  it.each(['', '1,', '0', '1-3', '1++2'])('refuses "%s"', text => {
    expect(() => parseClips(text)).toThrow('Cannot read the clip');
  });
});

describe('reading MP3 frames', () => {
  it('skips a tag, even when it holds something like a frame', () => {
    const sound = fs.readFileSync(MONO);
    const { frames } = readMp3(sound);
    const tag = Buffer.concat([
      Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 1, 0x48]), // 200 bytes
      sound.subarray(0, 200),
    ]);
    expect(readMp3(Buffer.concat([tag, sound])).frames).toEqual(frames);
  });

  it('skips broken data between frames and a tag at the end', () => {
    const { frames } = readMp3(fs.readFileSync(MONO));
    const broken = Buffer.concat([
      ...frames.slice(0, 5),
      Buffer.from([0, 0, 0xff, 0xf3, 0x40, 0xc4, 1, 2, 3]),
      ...frames.slice(5),
      Buffer.from('TAG'.padEnd(128)),
    ]);
    expect(readMp3(broken).frames).toEqual(frames);
  });
});
