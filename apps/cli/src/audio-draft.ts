import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseLessonMarkdown } from '@ankiniki/shared';
import { assertLessonOutput, writeLessonOutput } from './content-output';
import type { SpeechOptions, Transcribe } from './speech';

export interface AudioDraftOptions {
  packageId: string;
  title?: string;
  /** Every clip is an item of its own, instead of a cue followed by its answer. */
  single?: boolean;
  /** What the learner reads while the cue plays. */
  prompt: string;
  responseSeconds: number;
  /** Another reading of the same clips, to find mistakes. */
  compare?: string;
  /** JSON of `{ "heard": "correct" }`. Default: corrections.json by the clips. */
  corrections?: string;
  force?: boolean;
}

export interface AudioDraft {
  lessonPath: string;
  items: number;
  /** What the user should look at first. */
  check: string[];
}

interface Transcripts {
  model: string;
  language: string;
  clips: Record<string, { sha256: string; text: string }>;
}

interface HeardClip {
  file: string;
  text: string;
}

const isTexts = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(text => typeof text === 'string');

function readCorrections(folder: string, given?: string) {
  const file = given ?? path.join(folder, 'corrections.json');
  if (given === undefined && !fs.existsSync(file)) {
    return [];
  }
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${(error as Error).message}`);
  }
  if (!isTexts(value) || '' in value) {
    throw new Error(`${file} must look like { "heard": "correct" }`);
  }
  return Object.entries(value);
}

function listClips(folder: string): string[] {
  const files = fs
    .readdirSync(folder)
    .filter(file => path.extname(file).toLowerCase() === '.mp3')
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (files.length === 0) {
    throw new Error(`There are no .mp3 clips in ${folder}`);
  }
  return files;
}

function readTranscripts(
  file: string,
  { model, language }: SpeechOptions
): Transcripts {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Transcripts;
    if (
      saved.model === model &&
      saved.language === language &&
      typeof saved.clips === 'object' &&
      saved.clips !== null
    ) {
      return saved;
    }
  } catch {
    // Missing or broken: it only saves time, and is made anew.
  }
  return { model, language, clips: {} };
}

/** The text of every clip. Saved by the clips, so that each is heard once. */
async function hear(
  folder: string,
  files: string[],
  speech: SpeechOptions,
  transcribe: Transcribe,
  log: (message: string) => void
): Promise<HeardClip[]> {
  const saveTo = path.join(folder, 'transcripts.json');
  const saved = readTranscripts(saveTo, speech);
  const heard: HeardClip[] = [];
  for (const [i, file] of files.entries()) {
    const bytes = fs.readFileSync(path.join(folder, file));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let text = saved.clips[file]?.text;
    if (saved.clips[file]?.sha256 !== sha256 || typeof text !== 'string') {
      try {
        text = await transcribe(bytes);
      } catch (error) {
        throw new Error(`${file}: ${(error as Error).message}`);
      }
      log(`${i + 1}/${files.length} ${file}: ${text}`);
      saved.clips[file] = { sha256, text };
      // After each clip, so that stopping halfway loses nothing.
      writeLessonOutput(saveTo, `${JSON.stringify(saved, null, 2)}\n`, true);
    }
    heard.push({ file, text });
  }
  return heard;
}

/** The file name as an ID. It becomes part of the identity of the cards. */
function clipId(file: string): string {
  const id = path
    .basename(file, path.extname(file))
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[^a-zA-Z0-9]+/, '');
  if (!id) {
    throw new Error(`Give ${file} a name with a Latin letter or a digit`);
  }
  return id;
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]/gu, '')
    .replace(/ +/g, ' ')
    .trim();

function draftMarkdown(
  clips: HeardClip[],
  title: string,
  { packageId, single, prompt, responseSeconds }: AudioDraftOptions
): string {
  const step = single ? 1 : 2;
  const items: string[] = [];
  for (let i = 0; i < clips.length; i += step) {
    const cue = clips[i];
    const answer = clips[i + step - 1];
    items.push(
      [
        `## item: ${clipId(cue.file)}`,
        '',
        '```meta',
        'bodyFormat: plain',
        'activities:',
        '  - activityId: listen',
        '    kind: audio-response',
        `    promptAudioId: ${JSON.stringify(clipId(cue.file))}`,
        ...(single
          ? []
          : [`    answerAudioId: ${JSON.stringify(clipId(answer.file))}`]),
        `    responseSeconds: ${responseSeconds}`,
        '```',
        '',
        '### Prompt',
        '',
        prompt,
        '',
        '### Answer',
        '',
        answer.text || '(nothing heard)',
        '',
        ...(single
          ? []
          : [
              '### Explanation',
              '',
              `Cue: ${cue.text || '(nothing heard)'}`,
              '',
            ]),
      ].join('\n')
    );
  }
  return [
    '---',
    `packageId: ${JSON.stringify(packageId)}`,
    'revision: 1',
    `title: ${JSON.stringify(title)}`,
    'visibility: private',
    'assets:',
    ...clips.flatMap(({ file }) => [
      `  - assetId: ${JSON.stringify(clipId(file))}`,
      `    path: ${JSON.stringify(file)}`,
      '    visibility: private',
    ]),
    '---',
    '',
    items.join('\n'),
  ].join('\n');
}

/**
 * Writes `lesson.md` next to a folder's clips, with the text a speech model
 * heard in them. It is a draft: the user has to read it before learning from it.
 */
export async function draftAudioLesson(
  folder: string,
  options: AudioDraftOptions,
  speech: SpeechOptions,
  loadTranscriber: () => Promise<Transcribe>,
  log: (message: string) => void
): Promise<AudioDraft> {
  const lessonPath = path.join(path.resolve(folder), 'lesson.md');
  const force = options.force === true;
  const title = options.title ?? path.basename(path.resolve(folder));
  const corrections = readCorrections(folder, options.corrections);
  const files = listClips(folder);
  if (!options.single && files.length % 2 !== 0) {
    throw new Error(
      `Found ${files.length} clips. They have to alternate: a cue, then its answer. Use --single if each clip is an item of its own`
    );
  }
  const others = options.compare ? listClips(options.compare) : undefined;
  if (others && others.length !== files.length) {
    throw new Error(
      `Cannot compare ${files.length} clips with ${others.length} in ${options.compare}`
    );
  }
  // Everything that can be wrong should come up before minutes of listening.
  const ids = new Map<string, string>();
  for (const file of files) {
    const id = clipId(file);
    const same = ids.get(id.toLowerCase());
    if (same) {
      throw new Error(`${same} and ${file} would get the same ID: ${id}`);
    }
    ids.set(id.toLowerCase(), file);
  }
  parseLessonMarkdown(
    draftMarkdown(
      files.map(file => ({ file, text: 'text' })),
      title,
      options
    ),
    { filePath: lessonPath }
  );
  assertLessonOutput(lessonPath, [], force);

  let loaded: Promise<Transcribe> | undefined;
  const transcribe: Transcribe = async mp3 =>
    (await (loaded ??= loadTranscriber()))(mp3);
  const correct = (clips: HeardClip[]) =>
    clips.map(({ file, text }) => ({
      file,
      text: corrections.reduce((t, [heard, right]) => {
        return t.replaceAll(heard, () => right);
      }, text),
    }));
  const clips = correct(await hear(folder, files, speech, transcribe, log));
  const check = clips
    .filter(({ text }) => !text)
    .map(({ file }) => `${file}: nothing heard`);
  if (options.compare && others) {
    correct(
      await hear(options.compare, others, speech, transcribe, log)
    ).forEach((other, i) => {
      if (plain(other.text) !== plain(clips[i].text)) {
        check.push(
          `${clips[i].file}: "${clips[i].text}" / other reading: "${other.text}"`
        );
      }
    });
  }

  const markdown = draftMarkdown(clips, title, options);
  parseLessonMarkdown(markdown, { filePath: lessonPath });
  writeLessonOutput(lessonPath, markdown, force);
  return {
    lessonPath,
    items: files.length / (options.single ? 1 : 2),
    check,
  };
}

export function formatDraft({ lessonPath, items, check }: AudioDraft): string {
  return [
    `Drafted ${items} items -> ${lessonPath}`,
    ...(check.length > 0
      ? ['Check these first:', ...check.map(line => `  ${line}`)]
      : []),
    'A speech model wrote the text and makes mistakes, mostly in names. Read all of it before you learn from it.',
  ].join('\n');
}
