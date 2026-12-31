import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftAudioLesson, type AudioDraftOptions } from '../audio-draft';
import { compileLesson } from '../content-build';
import { localTranscriber, speechSamples } from '../speech';

const TONES = path.join(__dirname, 'audio', 'tones-22k-mono.mp3');
const STEREO = path.join(__dirname, 'audio', 'tones-44k-stereo.mp3');
const SPEECH = { model: 'm', language: 'en', threads: 1 };
const OPTIONS: AudioDraftOptions = {
  packageId: 'my.drills',
  prompt: 'Listen and respond.',
  responseSeconds: 3,
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiniki-draft-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Clips whose "sound" is what the fake model hears in them. */
function clips(texts: Record<string, string>, folder = dir) {
  fs.mkdirSync(folder, { recursive: true });
  for (const [file, text] of Object.entries(texts)) {
    fs.writeFileSync(path.join(folder, file), text);
  }
}
const transcribe = vi.fn(async (mp3: Uint8Array) =>
  Buffer.from(mp3).toString().replace('(silence)', '')
);
const draft = (options: Partial<AudioDraftOptions> = {}, speech = SPEECH) => {
  transcribe.mockClear();
  return draftAudioLesson(
    dir,
    { ...OPTIONS, ...options },
    speech,
    async () => transcribe,
    () => {}
  );
};
const lesson = () => compileLesson(path.join(dir, 'lesson.md')).content;

describe('drafting a lesson from clips', () => {
  it('pairs each cue with its answer, in order of name', async () => {
    clips({
      'a-10.mp3': 'She plays.',
      'a-2.mp3': 'I play.',
      'a-1.mp3': 'You play. I',
      'a-9.mp3': 'I play. she',
    });
    expect(await draft()).toMatchObject({ items: 2, check: [] });
    const { items, visibility, title } = lesson();
    expect(visibility).toBe('private');
    expect(title).toBe(path.basename(dir));
    expect(items.map(item => [item.itemId, item.answer.text])).toEqual([
      ['a-1', 'I play.'],
      ['a-9', 'She plays.'],
    ]);
    expect(items[0].activities).toEqual([
      {
        activityId: 'listen',
        kind: 'audio-response',
        promptAudioId: 'a-1',
        answerAudioId: 'a-2',
        responseSeconds: 3,
      },
    ]);
    expect(items[0].explanation?.text).toBe('Cue: You play. I');
  });

  it('makes an item of each clip with --single', async () => {
    clips({ '1.mp3': 'One.', '2.mp3': '# Two', '3.mp3': '(silence)' });
    expect((await draft({ single: true })).check).toEqual([
      '3.mp3: nothing heard',
    ]);
    expect(lesson().items.map(item => item.answer.text)).toEqual([
      'One.',
      '# Two',
      '(nothing heard)',
    ]);
  });

  it('hears a clip again only when it or the model changed', async () => {
    clips({ '1.mp3': 'One.', '2.mp3': 'Two.' });
    await draft();
    expect(transcribe).toHaveBeenCalledTimes(2);
    await draft({ force: true });
    expect(transcribe).toHaveBeenCalledTimes(0);
    clips({ '2.mp3': 'Too.' });
    await draft({ force: true });
    expect(transcribe).toHaveBeenCalledTimes(1);
    await draft({ force: true }, { ...SPEECH, model: 'other' });
    expect(transcribe).toHaveBeenCalledTimes(2);
  });

  it('keeps what it heard when it is stopped halfway', async () => {
    clips({ '1.mp3': 'One.', '2.mp3': 'Two.' });
    transcribe.mockImplementationOnce(async () => 'One.');
    transcribe.mockImplementationOnce(async () => {
      throw new Error('broken');
    });
    await expect(draft()).rejects.toThrow('2.mp3: broken');
    expect(fs.existsSync(path.join(dir, 'lesson.md'))).toBe(false);
    await draft();
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it('applies corrections literally on every run', async () => {
    clips({ '1.mp3': 'Ask Jon.', '2.mp3': 'Jon paid.' });
    clips({ 'corrections.json': '{ "Jon": "$& John" }' });
    await draft();
    expect(lesson().items[0].answer.text).toBe('$& John paid.');
    clips({ 'corrections.json': '["Jon"]' });
    await expect(draft({ force: true })).rejects.toThrow('must look like');
  });

  it('lists where another reading was heard differently', async () => {
    clips({ '1.mp3': 'Hello, there.', '2.mp3': 'I can’t.' });
    const compare = path.join(dir, 'slow');
    clips({ '1.mp3': 'hello there', '2.mp3': 'I can.' }, compare);
    expect((await draft({ compare })).check).toEqual([
      '2.mp3: "I can’t." / other reading: "I can."',
    ]);
    clips({ '3.mp3': 'more' }, compare);
    await expect(draft({ compare, force: true })).rejects.toThrow('compare');
  });

  it.each<[string, Record<string, string>, Partial<AudioDraftOptions>, string]>(
    [
      ['no clips', {}, {}, 'no .mp3 clips'],
      ['a clip without a pair', { '1.mp3': 'a' }, {}, '--single'],
      ['equal IDs', { 'a b.mp3': 'a', 'a-b.mp3': 'b' }, {}, 'same ID'],
      ['a name without letters', { '声.mp3': 'a', '1.mp3': 'b' }, {}, 'name'],
      [
        'a bad ID',
        { '1.mp3': 'a', '2.mp3': 'b' },
        { packageId: 'a b' },
        'lesson.md',
      ],
      [
        'a prompt that breaks the lesson',
        { '1.mp3': 'a', '2.mp3': 'b' },
        { prompt: '' },
        'lesson.md',
      ],
      [
        'a lesson',
        { '1.mp3': 'a', '2.mp3': 'b', 'lesson.md': 'x' },
        {},
        '--force',
      ],
    ]
  )('refuses %s before listening', async (_, files, options, message) => {
    clips(files);
    await expect(draft(options)).rejects.toThrow(message);
    expect(transcribe).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, 'transcripts.json'))).toBe(false);
  });
});

describe('speech recognition on this computer', () => {
  it.each([TONES, STEREO])('resamples %s to 16 kHz mono', async file => {
    const samples = await speechSamples(fs.readFileSync(file));
    expect(samples.length / 16000).toBeCloseTo(4.55, 1);
    // The first tone is 400 Hz: it crosses zero 800 times a second.
    const tone = samples.subarray(0.7 * 16000, 0.9 * 16000);
    const crossings = tone.filter((s, i) => i > 0 && s * tone[i - 1] < 0);
    expect(crossings.length).toBeGreaterThan(155);
    expect(crossings.length).toBeLessThan(165);
  });

  it('refuses clips longer than the model can hear', async () => {
    const long = Buffer.concat(Array(8).fill(fs.readFileSync(TONES)));
    await expect(speechSamples(long)).rejects.toThrow('split-audio');
  });

  it('says how to install the speech package', async () => {
    await expect(
      localTranscriber({ ...SPEECH, speechDir: dir }, () => {})
    ).rejects.toThrow('npm install --prefix');
  });

  it('downloads the model only if it is not here, and says so', async () => {
    const at = path.join(dir, 'node_modules/@huggingface/transformers');
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(
      path.join(at, 'index.js'),
      `const fs = require('fs');
exports.env = {};
exports.pipeline = async (task, model, options) => {
  const at = exports.env.cacheDir + '/model';
  if (options.local_files_only && !fs.existsSync(at)) throw new Error('missing');
  fs.writeFileSync(at, '');
  return async (samples, { language }) => ({
    text: ' ' + language + '\\n' + options.session_options.intraOpNumThreads + ' ',
  });
};`
    );
    const log = vi.fn();
    const options = { ...SPEECH, threads: 2, speechDir: dir };
    const hear = await localTranscriber(options, log);
    expect(await hear(fs.readFileSync(TONES))).toBe('en 2');
    expect(log).toHaveBeenCalledOnce();
    await localTranscriber(options, log);
    expect(log).toHaveBeenCalledOnce();
  });
});
