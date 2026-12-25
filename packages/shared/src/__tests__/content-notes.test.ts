import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_MODEL,
  contentNotes,
  speakModel,
  usedContentAssets,
} from '../content-notes';
import { AnyContentPackageSchema } from '../content-package';

const example = (name: string) =>
  AnyContentPackageSchema.parse(
    JSON.parse(
      readFileSync(
        new URL(
          `../../../../docs/examples/content/${name}/content.json`,
          import.meta.url
        ),
        'utf8'
      )
    )
  );

describe('lessons as notes', () => {
  it('keeps what to say, the answer and the reason apart', () => {
    const lesson = example('speaking');
    const [note, , last] = contentNotes(lesson);
    expect(note.key).toBe('ankiniki.example.speaking/think-for-a-second/speak');
    expect(note.model).toEqual(speakModel('en-US'));
    expect(Object.keys(note.fields)).toEqual(note.model.fields);
    expect(note.fields).toMatchObject({
      ContentId: note.key,
      Answer:
        '<div class="content-rich"><p>Let me think about that for a second.</p></div>',
      Seconds: '5',
      Source: '言えなかった英語の例 · MIT',
    });
    expect(last.fields.Explanation).toBe('');
    // Adding a sentence must not change the notes of the others.
    expect(contentNotes({ ...lesson, revision: 2 })).toEqual(
      contentNotes(lesson)
    );
  });

  it('takes the voice from the note type', () => {
    const american = speakModel('en-US');
    const british = speakModel('en-GB');
    expect(american.name).not.toBe(british.name);
    expect(british.templates[0].back).toContain('{{tts en_GB:Answer}}');
    expect(american.templates[0].front).not.toContain('Answer');
  });

  it('names the files that questions play', () => {
    const lesson = example('basic-practice');
    const [asset] = usedContentAssets(lesson);
    const notes = contentNotes(lesson);
    expect(new Set(notes.map(note => note.model))).toEqual(
      new Set([CONTENT_MODEL])
    );
    expect(notes.at(-1)!.fields.Front).toContain(
      `[sound:ankiniki-${asset.sha256}.wav]`
    );
    expect(usedContentAssets(example('speaking'))).toEqual([]);
  });
});
