export function describeError(error: unknown): string {
  if (
    error instanceof Error &&
    error.name === 'ZodError' &&
    'issues' in error
  ) {
    const issues = (error as { issues: { path: unknown[]; message: string }[] })
      .issues;
    return `Invalid import options: ${issues
      .map(issue => `${issue.path.join('.') || 'options'}: ${issue.message}`)
      .join('; ')}`;
  }
  return error instanceof Error ? error.message : 'Unknown error';
}

/** Asks a yes/no question; without a terminal nobody could answer it. */
export async function askInTerminal(message: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new Error(
      'Changing notes needs a confirmation. Check the plan, then add --yes to run without a terminal'
    );
  }
  const { default: inquirer } = await import('inquirer');
  const { ok } = await inquirer.prompt<{ ok: boolean }>([
    { type: 'confirm', name: 'ok', message, default: false },
  ]);
  return ok;
}

const EXCERPT_LENGTH = 80;

/** Both values from shortly before their first difference. */
export function excerpts(before: string, after: string): [string, string] {
  let start = 0;
  while (start < before.length && before[start] === after[start]) {
    start++;
  }
  start = Math.max(0, start - 20);
  const cut = (value: string) =>
    `${start > 0 ? '…' : ''}${JSON.stringify(value.slice(start, start + EXCERPT_LENGTH))}${value.length > start + EXCERPT_LENGTH ? '…' : ''}`;
  return [cut(before), cut(after)];
}
