import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createStatusCommand } from '../commands/status';

// mockPing starts with 'mock' so vi.mock hoisting can access it
const mockPing = vi.fn().mockResolvedValue(true);
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

vi.mock('../anki-client', () => ({
  AnkiClient: class {
    ping = mockPing;
  },
}));
vi.mock('../config', () => ({
  loadConfig: vi.fn().mockReturnValue({
    ankiConnectUrl: 'http://localhost:8765',
    mlServiceUrl: 'http://localhost:8000',
    defaultDeck: 'Default',
    defaultModel: 'Basic',
  }),
}));

const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

function mlHealthy(): void {
  mockFetch.mockResolvedValue(
    new Response(
      JSON.stringify({
        status: 'healthy',
        version: '1.0.0',
        services: { openai: 'available' },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  );
}

function mlDown(): void {
  mockFetch.mockRejectedValue(new TypeError('fetch failed'));
}

describe('status command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPing.mockResolvedValue(true);
    consoleSpy.mockImplementation(() => {});
  });

  async function runStatus() {
    const cmd = createStatusCommand();
    await cmd.parseAsync([], { from: 'user' });
  }

  function output(): string {
    return consoleSpy.mock.calls.map(c => c[0]).join('\n');
  }

  it('checks the ML service health endpoint directly', async () => {
    mlHealthy();

    await runStatus();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe('http://localhost:8000/health');
    expect(output()).toContain('All core services are reachable');
    expect(output()).toContain('openai: available');
  });

  it('reports anki-only when the ML service is down', async () => {
    mlDown();

    await runStatus();

    expect(output()).toContain('AnkiConnect is reachable');
    expect(output()).toContain('import and study commands are ready');
    expect(output()).toContain('ML service (optional)');
    expect(output()).toContain('npm run ml-service:dev');
    expect(output()).toContain('Start the ML service only for note generate');
  });

  it('reports fully-down when AnkiConnect ping fails', async () => {
    mockPing.mockResolvedValueOnce(false);
    mlDown();

    await runStatus();

    expect(output()).toContain('AnkiConnect is not reachable');
  });

  it('no longer reports an Express backend', async () => {
    mlHealthy();

    await runStatus();

    expect(output()).not.toContain('Backend');
    expect(output()).not.toContain('3001');
  });

  it('outputs configured URLs and deck/model', async () => {
    mlDown();

    await runStatus();

    expect(output()).toContain('http://localhost:8765');
    expect(output()).toContain('http://localhost:8000');
    expect(output()).toContain('Default');
    expect(output()).toContain('Basic');
  });
});
