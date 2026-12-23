import { describe, expect, it } from 'vitest';
import {
  EXCHANGE_APPLY_ACTIONS,
  applyExchangeArchiveImport,
} from '../anki-exchange-apply';
import { planExchangeArchiveImport } from '../anki-exchange-plan';
import { archive, fakeAnki, fixture, sha256 } from './fake-anki';

describe('applying an archive import', () => {
  it('writes models, decks, media, notes and card decks to an empty Anki', async () => {
    const source = archive();
    const { anki, state } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);
    const result = await applyExchangeArchiveImport(source, plan, anki);

    expect(result.failure).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(result.modelsCreated).toEqual(fixture.models.map(m => m.name));
    expect(result.decksCreated).toEqual([
      'Programming::Basics',
      'Programming::Memory',
      'Programming::Rust',
      'Review::Reversed',
    ]);
    expect(result.mediaStored.sort()).toEqual([
      '_code.css',
      'cue.wav',
      'diagram.svg',
    ]);
    expect(result.notesAdded.map(n => n.sourceNoteId)).toEqual(
      fixture.notes.map(n => n.noteId)
    );
    expect(result.cardsMoved).toBe(1);

    // Raw fields and tags are written unchanged.
    for (const { sourceNoteId, noteId } of result.notesAdded) {
      const written = state.notes.get(noteId)!;
      const original = fixture.notes.find(n => n.noteId === sourceNoteId)!;
      expect(written.fields).toEqual(original.fields);
      expect(written.tags).toEqual(original.tags);
    }
    // Every card ends up in its archived deck.
    const decksByNoteOrd = [...state.cards.values()]
      .map(card => {
        const source = result.notesAdded.find(n => n.noteId === card.note)!;
        return `${source.sourceNoteId}/${card.ord}=${card.deckName}`;
      })
      .sort();
    expect(decksByNoteOrd).toEqual(
      fixture.cards.map(c => `${c.noteId}/${c.ord}=${c.deckName}`).sort()
    );
    // Media bytes round-trip and nothing was overwritten.
    for (const entry of source.media) {
      expect(
        sha256(
          new Uint8Array(Buffer.from(state.media.get(entry.name)!, 'base64'))
        )
      ).toBe(entry.sha256);
    }
    expect(
      anki.storeMediaFile.mock.calls.every(call => call[2] === false)
    ).toBe(true);
    // Created models match the archive exactly, so a new plan sees them as identical.
    const again = await planExchangeArchiveImport(source, anki, sha256);
    expect(again.models.every(m => m.action === 'match')).toBe(true);
    expect(again.media.every(m => m.action === 'skip-identical')).toBe(true);
    expect(again.summary.notesBlocked).toBe(3);
  });

  it('refuses a plan that cannot apply, and unsupported AnkiConnect, before writing', async () => {
    const source = archive();
    const { anki } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);

    await expect(
      applyExchangeArchiveImport(source, { ...plan, canApply: false }, anki)
    ).rejects.toThrow(/cannot be applied/);

    anki.supportedActions.mockImplementation(async (actions: string[]) =>
      actions.filter(a => a !== 'changeDeck')
    );
    await expect(
      applyExchangeArchiveImport(source, plan, anki)
    ).rejects.toThrow(/cannot apply an archive import[\s\S]*changeDeck/);
    expect(anki.supportedActions).toHaveBeenLastCalledWith([
      ...EXCHANGE_APPLY_ACTIONS,
    ]);
    expect(anki.createModel).not.toHaveBeenCalled();
    expect(anki.addNote).not.toHaveBeenCalled();
  });

  it('stops at the first failed write and reports what was written', async () => {
    const source = archive();
    const { anki } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);
    const addNote = anki.addNote.getMockImplementation()!;
    anki.addNote.mockImplementation(async (deck, model, fields, tags) => {
      if (model === 'Cloze') {
        throw new Error('collection is not available');
      }
      return addNote(deck, model, fields, tags);
    });

    const result = await applyExchangeArchiveImport(source, plan, anki);
    expect(result.failure).toEqual({
      step: 'note',
      item: 'note 1700000000002',
      message: 'collection is not available',
    });
    expect(result.modelsCreated).toHaveLength(3);
    expect(result.mediaStored).toHaveLength(3);
    expect(result.notesAdded.map(n => n.sourceNoteId)).toEqual([1700000000001]);
    expect(anki.addNote).toHaveBeenCalledTimes(2);
  });

  it('fails instead of storing media under another name', async () => {
    const source = archive();
    const { anki, state } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);
    // A file with the same name appears after planning.
    state.media.set('diagram.svg', Buffer.from('<svg/>').toString('base64'));

    const result = await applyExchangeArchiveImport(source, plan, anki);
    expect(result.failure).toMatchObject({
      step: 'media',
      item: 'diagram.svg',
      message: expect.stringContaining('diagram.svg-1'),
    });
    expect(result.notesAdded).toEqual([]);
  });

  it('warns when Anki generates different cards than the archive', async () => {
    const source = archive();
    // The archive says the cloze note has a third card that Anki will not generate.
    source.cards.push({
      cardId: 1700000001006,
      noteId: 1700000000002,
      ord: 2,
      deckName: 'Programming::Memory',
    });
    const { anki } = fakeAnki();
    const plan = await planExchangeArchiveImport(source, anki, sha256);
    const result = await applyExchangeArchiveImport(source, plan, anki);
    expect(result.failure).toBeUndefined();
    expect(result.warnings).toEqual([
      'note 1700000000002: Anki generated card ordinals [0, 1], archive has [0, 1, 2]',
    ]);
  });
});
