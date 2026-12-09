/**
 * Status command - Health dashboard for the entire Ankiniki ecosystem
 */

import { Command } from 'commander';
import chalk from 'chalk';
import {
  ANKI_CONNECT,
  MlServiceClient,
  MlServiceError,
} from '@ankiniki/shared';
import { AnkiClient } from '../anki-client';
import { loadConfig } from '../config';

// ── Symbols ───────────────────────────────────────────────────────────────────

const OK = chalk.green('✓');
const WARN = chalk.yellow('⚠');
const FAIL = chalk.red('✗');

// ── Types ─────────────────────────────────────────────────────────────────────

interface ServiceStatus {
  name: string;
  url: string;
  ok: boolean;
  detail?: string;
  hint?: string;
}

// ── Checks ────────────────────────────────────────────────────────────────────

async function checkAnkiConnect(url: string): Promise<ServiceStatus> {
  const client = new AnkiClient();
  try {
    const ok = await client.ping();
    return {
      name: 'AnkiConnect',
      url,
      ok,
      detail: ok ? undefined : 'ping returned false',
      hint: ok
        ? undefined
        : 'Make sure Anki is running and the AnkiConnect addon is installed.',
    };
  } catch (error) {
    return {
      name: 'AnkiConnect',
      url,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      hint: 'Make sure Anki is running and the AnkiConnect addon is installed.',
    };
  }
}

async function checkMlService(
  mlUrl: string
): Promise<ServiceStatus & { services?: Record<string, string> }> {
  const client = new MlServiceClient({ baseURL: mlUrl });
  try {
    const health = await client.health();
    return {
      name: 'ML service',
      url: client.baseURL,
      ok: true,
      services: health.services,
    };
  } catch (error) {
    return {
      name: 'ML service',
      url: client.baseURL,
      ok: false,
      detail: error instanceof MlServiceError ? undefined : String(error),
      hint: 'Optional — only note generate uses it. Start it with: mise exec -- npm run ml-service:dev',
    };
  }
}

// ── Rendering ─────────────────────────────────────────────────────────────────

function renderService(s: ServiceStatus): void {
  const icon = s.ok ? OK : FAIL;
  const nameStr = s.ok ? chalk.white(s.name) : chalk.red(s.name);
  const urlStr = chalk.gray(s.url);
  console.log(`  ${icon}  ${nameStr}  ${urlStr}`);
  if (s.detail) {
    console.log(`     ${chalk.red(s.detail)}`);
  }
  if (s.hint) {
    console.log(`     ${chalk.yellow('→')} ${chalk.gray(s.hint)}`);
  }
}

// ── Command ───────────────────────────────────────────────────────────────────

export function createStatusCommand(): Command {
  const command = new Command('status');

  command
    .description('Show health status of all Ankiniki services')
    .action(async () => {
      const config = loadConfig();

      const ankiUrl = config.ankiConnectUrl ?? ANKI_CONNECT.DEFAULT_URL;
      const mlUrl = config.mlServiceUrl;

      console.log(chalk.bold('\n📊 Ankiniki status\n'));

      // Run all checks in parallel
      const [anki, ml] = await Promise.all([
        checkAnkiConnect(ankiUrl),
        checkMlService(mlUrl),
      ]);

      // ── Services ──────────────────────────────────────────────────────
      console.log(chalk.bold('Services'));
      renderService(anki);

      // ML service is optional (only note generate) — warn, never hard-fail
      const mlIcon = ml.ok ? OK : WARN;
      const mlName = ml.ok
        ? chalk.white(ml.name)
        : chalk.yellow(`${ml.name} (optional)`);
      console.log(`  ${mlIcon}  ${mlName}  ${chalk.gray(ml.url)}`);
      if (!ml.ok && ml.hint) {
        console.log(`     ${chalk.yellow('→')} ${chalk.gray(ml.hint)}`);
      }
      if (ml.ok && ml.services && Object.keys(ml.services).length) {
        const services = Object.entries(ml.services)
          .map(([name, state]) => `${name}: ${state}`)
          .join(', ');
        console.log(`     ${chalk.gray(services)}`);
      }

      // ── Configuration ─────────────────────────────────────────────────
      console.log(chalk.bold('\nConfiguration'));
      console.log(`  ${chalk.gray('AnkiConnect URL:')} ${chalk.cyan(ankiUrl)}`);
      console.log(`  ${chalk.gray('ML service URL: ')} ${chalk.cyan(mlUrl)}`);
      console.log(
        `  ${chalk.gray('Default deck:   ')} ${chalk.cyan(config.defaultDeck)}`
      );
      console.log(
        `  ${chalk.gray('Default model:  ')} ${chalk.cyan(config.defaultModel)}`
      );

      // ── Overall verdict ───────────────────────────────────────────────
      console.log();
      if (anki.ok && ml.ok) {
        console.log(
          chalk.green('✓ All core services are reachable — ready to use.')
        );
      } else if (anki.ok) {
        console.log(
          chalk.green(
            '✓ AnkiConnect is reachable — note, deck, import and study commands are ready.'
          )
        );
        console.log(
          chalk.gray('  Start the ML service only for note generate.')
        );
      } else {
        console.log(
          chalk.red('✗ AnkiConnect is not reachable — start Anki to begin.')
        );
      }
      console.log();
    });

  return command;
}
