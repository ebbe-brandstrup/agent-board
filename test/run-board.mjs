import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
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

/** How long a process a test asks to stop has to exit before the test says it did not. */
const STOP_MS = 30_000;

/**
 * Asks a long-running process a test started, such as a forwarder or a watching recorder, to stop:
 * SIGCONT, so a paused one hears it, then SIGTERM. Resolves once it has exited.
 *
 * @param {import('node:child_process').ChildProcess} child
 * @param {Promise<unknown>} exited the child's `exit`, listened for since it was started
 * @param {string} what the process, as a failure names it
 * @throws {Error} where it has not exited `STOP_MS` after SIGTERM; it is then killed first, so the
 *   test fails saying so, and its file ends, rather than the teardown waiting on it for ever
 */
export async function stopWithin(child, exited, what) {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGCONT');
    child.kill('SIGTERM');
  }
  const waiting = new AbortController();
  const inTime = await Promise.race([exited.then(() => true), sleep(STOP_MS, false, { signal: waiting.signal }).catch(() => true)]);
  waiting.abort();
  if (inTime) return;
  child.kill('SIGKILL');
  await exited;
  throw new Error(`${what} did not exit within ${STOP_MS} ms of SIGTERM, so it was killed`);
}

/**
 * Stops every process in `stoppable` at once, each by its own `stop()`, and resolves once all have
 * ended. One that fails to stop does not keep the others running.
 *
 * @param {{ stop: () => Promise<unknown> }[]} stoppable
 * @throws the first failure among them, once every one has ended
 */
export async function stopAll(stoppable) {
  const failed = (await Promise.allSettled(stoppable.map((one) => one.stop()))).find(({ status }) => status === 'rejected');
  if (failed !== undefined) throw failed.reason;
}
