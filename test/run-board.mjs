import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { commandPath } from './commands.mjs';

/**
 * Runs `board` with `args` in `env`, with `stdin` on its standard input.
 *
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>}
 */
export async function runBoard(args, env, input) {
  return runCommand('board', args, env, input);
}

/**
 * Runs the package's command `name` with `args` in `env`, with `stdin` on its standard input.
 *
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>}
 */
export async function runCommand(name, args, env, { stdin } = {}) {
  const child = spawn(process.execPath, [commandPath(name), ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const [stdout, stderr] = [collect(child.stdout), collect(child.stderr)];
  child.stdin.end(stdin ?? '');
  const [status] = await once(child, 'close');
  return { status, stdout: await stdout, stderr: await stderr };
}

/** @returns {{ status: number, value: unknown }} the run's exit status and the one JSON value it printed */
export function valueOf({ status, stdout, stderr }) {
  try {
    return { status, value: JSON.parse(stdout) };
  } catch {
    throw new Error(`board printed no JSON value (exit ${status}): ${stdout}${stderr}`);
  }
}

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

