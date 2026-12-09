/**
 * Shared utilities for all import route handlers.
 */

import multer from 'multer';
import {
  createImportNotes,
  validateCards,
  validateImportCards,
  type ImportSource,
  type ProcessedCard,
} from '@ankiniki/shared';
import { ankiConnect } from '../../services/ankiConnect';
import { logger } from '../../utils/logger';

// ─── Multer ───────────────────────────────────────────────────────────────────

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
  },
  fileFilter: (_req, file, cb) => {
    const allowedTypes = [
      'text/csv',
      'application/vnd.ms-excel',
      'text/plain',
      'application/json',
      'text/json',
    ];
    const allowedExtensions = ['.csv', '.txt', '.json', '.md', '.markdown'];

    const hasAllowedType = allowedTypes.includes(file.mimetype);
    const hasAllowedExtension = allowedExtensions.some(ext =>
      file.originalname.toLowerCase().endsWith(ext)
    );

    if (hasAllowedType || hasAllowedExtension) {
      cb(null, true);
    } else {
      cb(
        new Error(
          `Unsupported file type: ${file.mimetype}. Please upload a CSV, JSON, or Markdown file.`
        )
      );
    }
  },
});

// ─── Anki operations ──────────────────────────────────────────────────────────

/** Preview and apply share the same non-mutating model compatibility check. */
export function validateJsonCards(cards: ProcessedCard[]) {
  return validateImportCards(cards, ankiConnect);
}

/**
 * Create validated cards in Anki and return per-card results.
 * Handles deck creation, model validation, field mapping, and tag building.
 */
export function createCards(validCards: ProcessedCard[], source: ImportSource) {
  return createImportNotes(validCards, source, ankiConnect, logger);
}

export { validateCards };
