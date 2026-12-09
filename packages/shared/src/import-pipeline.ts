/**
 * Anki-side steps of note import, shared by the CLI and the Express routes.
 * Parsing stays in import-parsers; this module checks models and writes notes.
 */

import {
  buildImportTags,
  mapCardFields,
  validateCards,
  type ImportSource,
  type ProcessedCard,
} from './import-parsers';

/** The AnkiConnect operations import needs; AnkiConnectClient satisfies it. */
export interface ImportNoteTarget {
  modelNames(): Promise<string[]>;
  modelFieldNames(modelName: string): Promise<string[]>;
  getDeckNames(): Promise<string[]>;
  ensureDeckExists(
    deckName: string,
    existingDecks: Set<string>
  ): Promise<boolean>;
  addNote(
    deckName: string,
    modelName: string,
    fields: Record<string, string>,
    tags?: string[]
  ): Promise<number>;
}

export interface ImportPipelineLogger {
  info(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

export interface ImportNotesResult {
  results: ProcessedCard[];
  successfulCards: number;
  failedCards: number;
}

/**
 * Structural validation plus, for native-field records, a non-mutating check
 * that the model exists and its field names match exactly. Preview and apply
 * share this check.
 */
export async function validateImportCards(
  cards: ProcessedCard[],
  target: Pick<ImportNoteTarget, 'modelNames' | 'modelFieldNames'>
): Promise<{ valid: ProcessedCard[]; errors: ProcessedCard[] }> {
  const structural = validateCards(cards);
  if (!structural.valid.some(card => card.fields)) {
    return structural;
  }
  const models = new Set(await target.modelNames());
  const modelFields = new Map<string, string[]>();
  const valid: ProcessedCard[] = [];
  const errors = [...structural.errors];

  for (const card of structural.valid) {
    if (!card.fields) {
      valid.push(card);
      continue;
    }
    if (!models.has(card.model)) {
      errors.push({
        ...card,
        success: false,
        error: `Model '${card.model}' does not exist`,
      });
      continue;
    }
    let expected = modelFields.get(card.model);
    if (!expected) {
      expected = await target.modelFieldNames(card.model);
      modelFields.set(card.model, expected);
    }
    const fields = card.fields;
    const missing = expected.filter(
      name => !Object.prototype.hasOwnProperty.call(fields, name)
    );
    const extra = Object.keys(fields).filter(name => !expected.includes(name));
    if (missing.length || extra.length) {
      errors.push({
        ...card,
        success: false,
        error: `Fields do not match model '${card.model}' (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`,
      });
      continue;
    }
    valid.push(card);
  }
  return { valid, errors };
}

/**
 * Create validated cards in Anki and return per-card results. Native-field
 * records keep their raw fields and tags; authoring cards are mapped onto the
 * model and receive import tags.
 */
export async function createImportNotes(
  validCards: ProcessedCard[],
  source: ImportSource,
  target: ImportNoteTarget,
  logger?: ImportPipelineLogger
): Promise<ImportNotesResult> {
  const existingDecks = new Set(await target.getDeckNames());
  const existingModels = await target.modelNames();
  const results: ProcessedCard[] = [];

  for (const card of validCards) {
    try {
      if (!existingModels.includes(card.model)) {
        results.push({
          ...card,
          success: false,
          error: `Model '${card.model}' does not exist`,
        });
        continue;
      }

      const deckOk = await target.ensureDeckExists(card.deck, existingDecks);
      if (!deckOk) {
        results.push({
          ...card,
          success: false,
          error: `Failed to create or find deck '${card.deck}'`,
        });
        continue;
      }

      const fields =
        card.fields ?? mapCardFields(card.front, card.back, card.model);
      const allTags = card.fields
        ? card.tags
        : buildImportTags(card.tags, source, card.difficulty);

      const noteId = await target.addNote(
        card.deck,
        card.model,
        fields,
        allTags
      );

      results.push({ ...card, success: true, noteId });
      logger?.info(`Created card ${card.rowNumber}`, { noteId });
    } catch (error) {
      logger?.error(`Failed to create card ${card.rowNumber}`, error);
      results.push({
        ...card,
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return {
    results,
    successfulCards: results.filter(c => c.success).length,
    failedCards: results.filter(c => !c.success).length,
  };
}
