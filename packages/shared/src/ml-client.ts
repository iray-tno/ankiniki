/**
 * Client for the optional Python ML service (`services/ml-service`).
 *
 * CLI and VS Code call the service directly; there is no Express proxy. The
 * request/response shapes mirror the FastAPI models, so fields stay snake_case.
 */
import { ML_SERVICE } from './constants';
import { AnkinikiError } from './types';

/* eslint-disable @typescript-eslint/naming-convention */
export type MlContentType = 'code' | 'markdown' | 'text' | 'html' | 'pdf';
export type MlDifficulty = 'beginner' | 'intermediate' | 'advanced';

export interface GenerateCardsRequest {
  content: string;
  content_type: MlContentType;
  difficulty_level?: MlDifficulty;
  max_cards?: number;
  focus_areas?: string[];
  programming_language?: string;
  tags?: string[];
}

export interface GeneratedCard {
  front: string;
  back: string;
  tags: string[];
  difficulty: string;
  confidence_score: number;
  metadata?: Record<string, unknown>;
}

export interface GenerateCardsResponse {
  success: boolean;
  cards: GeneratedCard[];
  total_generated: number;
  processing_time?: number;
  error?: string;
}

export interface MlHealth {
  status: string;
  version: string;
  services: Record<string, string>;
  uptime?: number;
}
/* eslint-enable @typescript-eslint/naming-convention */

export class MlServiceError extends AnkinikiError {
  constructor(message: string) {
    super(message, 'ML_SERVICE_ERROR', 502);
    this.name = 'MlServiceError';
  }
}

export interface MlServiceClientOptions {
  baseURL?: string;
  /** Timeout for generation requests in milliseconds. */
  timeout?: number;
}

/** Hint shown when the optional ML service is not running. */
export const ML_SERVICE_START_HINT =
  'The ML service is optional. Start it with: mise exec -- npm run ml-service:dev';

export class MlServiceClient {
  readonly baseURL: string;
  private timeout: number;

  constructor(options: MlServiceClientOptions = {}) {
    this.baseURL = (options.baseURL || ML_SERVICE.DEFAULT_URL).replace(
      /\/+$/,
      ''
    );
    this.timeout = options.timeout ?? ML_SERVICE.GENERATE_TIMEOUT;
  }

  /** `GET /health`. Throws `MlServiceError` when the service is unreachable. */
  async health(timeout: number = ML_SERVICE.HEALTH_TIMEOUT): Promise<MlHealth> {
    return this.request<MlHealth>('/health', { method: 'GET' }, timeout);
  }

  /**
   * `POST /generate/cards`. The service itself falls back to template-based
   * generation when no AI provider is configured.
   */
  async generateCards(
    request: GenerateCardsRequest
  ): Promise<GenerateCardsResponse> {
    const response = await this.request<GenerateCardsResponse>(
      '/generate/cards',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      },
      this.timeout
    );
    if (!response.success) {
      throw new MlServiceError(response.error || 'Card generation failed');
    }
    return { ...response, cards: response.cards ?? [] };
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    timeout: number
  ): Promise<T> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    let response: Response;
    try {
      response = await fetch(`${this.baseURL}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new MlServiceError(
          `ML service at ${this.baseURL} timed out after ${timeout} ms`
        );
      }
      throw new MlServiceError(
        `Cannot reach the ML service at ${this.baseURL}. ${ML_SERVICE_START_HINT}`
      );
    } finally {
      clearTimeout(timeoutId);
    }

    const body = (await response.json().catch(() => undefined)) as
      | (T & { detail?: unknown })
      | undefined;
    if (!response.ok) {
      throw new MlServiceError(
        `ML service error (HTTP ${response.status}): ${describeDetail(body?.detail)}`
      );
    }
    if (body === undefined) {
      throw new MlServiceError('ML service returned a non-JSON response');
    }
    return body;
  }
}

/** FastAPI `detail` is a string or a list of validation errors. */
function describeDetail(detail: unknown): string {
  if (typeof detail === 'string') {
    return detail;
  }
  if (Array.isArray(detail)) {
    return detail
      .map(d =>
        d && typeof d === 'object' && 'msg' in d ? String(d.msg) : String(d)
      )
      .join('; ');
  }
  return 'no details';
}
