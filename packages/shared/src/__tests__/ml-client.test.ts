import { afterEach, describe, expect, it, vi } from 'vitest';
import { MlServiceClient, MlServiceError } from '../ml-client';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const card = {
  front: 'What is Rust?',
  back: 'A systems language',
  tags: ['rust'],
  difficulty: 'beginner',
  confidence_score: 0.9,
};

describe('MlServiceClient', () => {
  afterEach(() => {
    mockFetch.mockReset();
  });

  it('posts generation requests directly to the ML service', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, cards: [card], total_generated: 1 })
    );
    const client = new MlServiceClient({ baseURL: 'http://ml:8000/' });

    const result = await client.generateCards({
      content: 'fn main() {}',
      content_type: 'code',
      max_cards: 3,
    });

    expect(result.cards).toEqual([card]);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('http://ml:8000/generate/cards');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      content: 'fn main() {}',
      content_type: 'code',
      max_cards: 3,
    });
  });

  it('defaults to localhost:8000', () => {
    expect(new MlServiceClient().baseURL).toBe('http://localhost:8000');
  });

  it('throws when the service reports success: false', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        success: false,
        cards: [],
        total_generated: 0,
        error: 'model failed',
      })
    );

    await expect(
      new MlServiceClient().generateCards({
        content: 'x',
        content_type: 'text',
      })
    ).rejects.toThrow('model failed');
  });

  it('surfaces FastAPI string and validation details', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ detail: 'Error generating cards: boom' }, 500)
    );
    await expect(
      new MlServiceClient().generateCards({
        content: 'x',
        content_type: 'text',
      })
    ).rejects.toThrow('HTTP 500): Error generating cards: boom');

    mockFetch.mockResolvedValueOnce(
      jsonResponse({ detail: [{ msg: 'field required' }] }, 422)
    );
    await expect(
      new MlServiceClient().generateCards({
        content: 'x',
        content_type: 'text',
      })
    ).rejects.toThrow('HTTP 422): field required');
  });

  it('reports an unreachable service with a start hint', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));

    const error = await new MlServiceClient().health().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MlServiceError);
    expect((error as Error).message).toContain(
      'Cannot reach the ML service at http://localhost:8000'
    );
    expect((error as Error).message).toContain('ml-service:dev');
  });

  it('reports timeouts', async () => {
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    mockFetch.mockRejectedValueOnce(abort);

    await expect(new MlServiceClient().health(10)).rejects.toThrow(
      'timed out after 10 ms'
    );
  });

  it('reads /health', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ status: 'healthy', version: '1.0.0', services: {} })
    );

    await expect(new MlServiceClient().health()).resolves.toMatchObject({
      status: 'healthy',
    });
    expect(mockFetch.mock.calls[0][0]).toBe('http://localhost:8000/health');
  });
});
