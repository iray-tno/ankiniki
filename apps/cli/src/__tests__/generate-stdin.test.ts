import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { createGenerateCommand } from '../commands/generate';

// ── Mocks ──────────────────────────────────────────────────────────────────

const mockAnkiClient = {
  ping: vi.fn().mockResolvedValue(true),
  getDeckNames: vi.fn().mockResolvedValue(['Default']),
  createDeck: vi.fn().mockResolvedValue(1),
  addNote: vi.fn().mockResolvedValue(12345),
};

vi.mock('../anki-client', () => ({
  AnkiClient: class {
    constructor() {
      return mockAnkiClient;
    }
  },
}));

vi.mock('../config', () => ({
  loadConfig: vi.fn().mockReturnValue({
    defaultDeck: 'Default',
    mlServiceUrl: 'http://localhost:8000',
  }),
}));

vi.mock('ora', () => ({
  default: vi.fn(() => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
    stop: vi.fn().mockReturnThis(),
  })),
}));

vi.mock('inquirer', () => ({
  default: {
    prompt: vi.fn().mockResolvedValue({ selected: [0] }),
  },
}));

// Generation calls the ML service directly (no Express backend).
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

function mlResponse(): Response {
  return new Response(
    JSON.stringify({
      success: true,
      total_generated: 1,
      cards: [
        {
          front: 'What is TypeScript?',
          back: 'A typed superset of JavaScript',
          tags: ['typescript'],
          difficulty: 'beginner',
          confidence_score: 0.9,
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

/** URL and parsed JSON body of the last ML request. */
function lastMlRequest(): [string, Record<string, unknown>] {
  const [url, init] = mockFetch.mock.calls.at(-1)!;
  return [url, JSON.parse(init.body)];
}

const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

// ── Helpers ────────────────────────────────────────────────────────────────

function makeStdin(text: string): EventEmitter & { setEncoding: () => void } {
  const emitter = new EventEmitter() as EventEmitter & {
    setEncoding: () => void;
  };
  emitter.setEncoding = vi.fn() as unknown as () => void;
  // Emit asynchronously so the listener is registered first
  setImmediate(() => {
    emitter.emit('data', text);
    emitter.emit('end');
  });
  return emitter;
}

async function run(args: string[] = []) {
  const cmd = createGenerateCommand();
  await cmd.parseAsync(args, { from: 'user' });
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('generate --stdin', () => {
  let originalStdin: NodeJS.ReadStream;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockImplementation(async () => mlResponse());
    mockAnkiClient.ping.mockResolvedValue(true);
    mockAnkiClient.getDeckNames.mockResolvedValue(['Default']);
    mockAnkiClient.addNote.mockResolvedValue(12345);
    consoleSpy.mockImplementation(() => {});
    consoleErrorSpy.mockImplementation(() => {});
    originalStdin = process.stdin;
  });

  afterEach(() => {
    Object.defineProperty(process, 'stdin', {
      value: originalStdin,
      writable: true,
    });
  });

  function setStdin(text: string) {
    Object.defineProperty(process, 'stdin', {
      value: makeStdin(text),
      writable: true,
    });
  }

  it('reads content from stdin and generates cards', async () => {
    setStdin('# TypeScript Guide\n\nTypeScript is a typed language.');

    await run(['--stdin', '--yes']);

    const [url, body] = lastMlRequest();
    expect(url).toBe('http://localhost:8000/generate/cards');
    expect(body.content).toContain('TypeScript');
    expect(mockAnkiClient.addNote).toHaveBeenCalled();
  });

  it('shows <stdin> as the source label', async () => {
    setStdin('# Hello\n\nSome content');

    await run(['--stdin', '--yes']);

    const output = consoleSpy.mock.calls.map(c => String(c[0])).join('\n');
    expect(output).toContain('<stdin>');
  });

  it('auto-detects markdown from content starting with #', async () => {
    setStdin('# Markdown heading\n\nSome content here.');

    await run(['--stdin', '--yes']);

    expect(lastMlRequest()[1]).toMatchObject({ content_type: 'markdown' });
  });

  it('auto-detects code from content with function keyword', async () => {
    setStdin('function hello() { return "world"; }');

    await run(['--stdin', '--yes']);

    expect(lastMlRequest()[1]).toMatchObject({ content_type: 'code' });
  });

  it('falls back to text when no code or markdown markers', async () => {
    setStdin('This is plain prose about something interesting.');

    await run(['--stdin', '--yes']);

    expect(lastMlRequest()[1]).toMatchObject({ content_type: 'text' });
  });

  it('--content-type overrides auto-detection', async () => {
    setStdin('function foo() {}');

    await run(['--stdin', '--content-type', 'markdown', '--yes']);

    expect(lastMlRequest()[1]).toMatchObject({ content_type: 'markdown' });
  });

  it('exits when neither file nor --stdin is provided', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit: 1');
    });

    await expect(run([])).rejects.toThrow('process.exit: 1');

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('--stdin')
    );
    exitSpy.mockRestore();
  });

  it('exits when both file and --stdin are provided', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit: 1');
    });

    await expect(run(['somefile.md', '--stdin'])).rejects.toThrow(
      'process.exit: 1'
    );

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Cannot use both')
    );
    exitSpy.mockRestore();
  });

  it('exits when stdin content is empty', async () => {
    setStdin('   \n  ');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit: 1');
    });

    await expect(run(['--stdin'])).rejects.toThrow('process.exit: 1');

    exitSpy.mockRestore();
  });

  it('explains how to start the ML service when it is unreachable', async () => {
    setStdin('Some prose to turn into cards.');
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit: 1');
    });

    await expect(run(['--stdin', '--yes'])).rejects.toThrow('process.exit: 1');

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Cannot reach the ML service')
    );
    expect(mockAnkiClient.addNote).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });
});
