import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { commandPath } from './commands.mjs';
import { NO_CASE, settles } from './watchdog.mjs';
import { processIdentity } from '../src/harness-process.mjs';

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
  return runProcess(process.execPath, [commandPath(name), ...args], { env, stdin });
}

/**
 * Runs `command` with `args` in `env`, with `stdin` on its standard input, to its end, under the
 * supervisor as `startSupervised` starts a command, so a run the test's file leaves behind, killed
 * mid-case, ends with it. It runs in the folder `cwd`, the test's own where not given. A command
 * that ends without reading all of `stdin` is answered as any other: what it did not read is not a
 * failure of the run.
 *
 * @returns {Promise<{ status: number | null, signal: string | null, stdout: string, stderr: string }>}
 * @throws {Error} where it has not ended within the watchdog, it is then killed; or where writing its
 *   standard input failed other than by the command not reading it
 */
export async function runProcess(command, args, { env, stdin, cwd }) {
  const started = await startSupervised(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const { supervisor } = started;
  const [stdout, stderr] = [collect(supervisor.stdout), collect(supervisor.stderr)];
  const closed = once(supervisor, 'close');
  const writing = inputWritten(supervisor.stdin);
  supervisor.stdin.end(stdin ?? '');
  try {
    const [status, signal] = await settles(NO_CASE, closed, `${command} ${args.join(' ')} ends`);
    writing.check();
    return { status, signal, stdout: await stdout, stderr: await stderr };
  } finally {
    started.kill('SIGKILL');
    supervisor.stdio[3].destroy();
  }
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

/**
 * Starts `command` with `args` under `supervisor.mjs`, which ends it when this process closes the
 * lifeline: at `stop()`, and as well when the test's file ends, crashes or is killed from outside,
 * so the command, even one a case stopped with SIGSTOP, does not outlive them. Every process a test
 * runs past the call that started it is started here, and `runProcess` runs every other one through it.
 *
 * @param {string} command a program on the path, or a path to one
 * @param {string[]} args
 * @param {{ env: object, stdio: [unknown, unknown, unknown], cwd?: string }} options the command's environment,
 *   its standard input and outputs as `spawn` takes them, and the folder it runs in, the test's own
 *   where not given
 * @returns {Promise<{ pid: number, supervisor: import('node:child_process').ChildProcess, exited: Promise<unknown>,
 *   kill: (signal: string) => boolean, stop: () => Promise<void> }>} `pid` is the command's own, and
 *   `kill` signals the command alone, while its supervisor runs and so while the id is still the
 *   command's, so a case can stop, resume or end it; `supervisor` carries the
 *   command's standard streams and ends as the command did, with its exit status or by its signal,
 *   which `exited` resolves with
 * @throws {Error} where the command could not be started
 */
export async function startSupervised(command, args, { env, stdio, cwd }) {
  const supervisor = spawn(process.execPath, [SUPERVISOR, command, ...args], { env, cwd, stdio: [...stdio, 'pipe'] });
  const exited = once(supervisor, 'exit');
  const ended = () => supervisor.exitCode !== null || supervisor.signalCode !== null;
  const reported = once(supervisor.stdio[3], 'data').then(String);
  const pid = Number.parseInt(await settles(NO_CASE, Promise.race([reported, exited.then(() => '')]), `the supervisor of ${command} reports the process it runs`), 10);
  if (!Number.isInteger(pid)) throw new Error(`the supervisor of ${command} exited before it reported the process it runs`);
  const kill = (signal) => !ended() && signalled(pid, signal);
  const stop = async () => {
    try {
      await stopped({ kill, ended, exited }, `${command} ${pid}`);
    } finally {
      supervisor.stdio[3].destroy();
    }
  };
  return { pid, supervisor, exited, kill, stop };
}

const SUPERVISOR = fileURLToPath(new URL('./supervisor.mjs', import.meta.url));

/**
 * Sends `signal` to the process a case recorded starting, where its id is still held by that
 * process: one whose start, as `processIdentity` reads it, is the start recorded. An id the system
 * has given to another process since is left alone, and so is a record without its start.
 *
 * The check and the signal are two system calls, and no platform offers one that does both. A
 * process that exits between them, with its id given at once to another, would receive the signal.
 *
 * @param {{ pid: number, startedAt?: string }} started the process's id and its start, as recorded when it started
 * @param {NodeJS.Signals} signal
 * @returns {Promise<boolean>} whether it was sent
 */
export async function signalledIfStill({ pid, startedAt }, signal) {
  if (startedAt === undefined || (await processIdentity(pid))?.startedAt !== startedAt) return false;
  return signalled(pid, signal);
}

/**
 * Sends `signal` to process `pid`, where it still runs, as `ChildProcess#kill` does. A process that
 * has already exited is gone, not an error, so a caller never checks before it signals.
 *
 * @param {number} pid @param {NodeJS.Signals | 0} signal
 * @returns {boolean} whether it was sent; signal 0 sends nothing and answers whether the process runs
 */
export function signalled(pid, signal) {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

/** The state the system reports for process `pid`, as `ps -o stat=` prints it, or `''` where it holds no such process. */
async function stateOf(pid) {
  return (await runProcess('ps', ['-o', 'stat=', '-p', String(pid)], { env: process.env })).stdout.trim();
}

/**
 * @param {number} pid
 * @returns {Promise<boolean>} whether the process runs: the system holds it and it has not exited, so
 *   a zombie, one that has exited and is not yet reaped, does not run
 */
export const isRunning = async (pid) => {
  const state = await stateOf(pid);
  return state !== '' && !state.startsWith('Z');
};

/** @param {number} pid @returns {Promise<boolean>} whether the process is stopped, as the system reports its state */
export const isStopped = async (pid) => (await stateOf(pid)).startsWith('T');

/**
 * Asks a supervised command to stop: SIGCONT, so a paused one hears it, then SIGTERM. Resolves once
 * it has exited.
 *
 * @throws {Error} where it has not exited within the watchdog; it is then killed first, so the test
 *   fails saying so, and its file ends, rather than the teardown waiting on it for ever
 */
async function stopped({ kill, ended, exited }, what) {
  if (!ended()) {
    kill('SIGCONT');
    kill('SIGTERM');
  }
  try {
    await settles(NO_CASE, exited, `${what} exits on SIGTERM`);
  } catch (error) {
    kill('SIGKILL');
    await exited;
    throw error;
  }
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

/**
 * The ways a platform says that a write or an end of a stream failed because the other end is
 * closed: `EPIPE` for a write, `ENOTCONN` for the end of a socket pair, which is what a child's
 * standard input is on macOS, and `ECONNRESET` for a socket the other end reset. A command that ends
 * without reading its input closes its end, and the error it gives is one of these.
 */
const READER_GONE = new Set(['EPIPE', 'ENOTCONN', 'ECONNRESET']);

/**
 * Watches the writing of a run's standard input: `check()` throws where it failed while the command's
 * end was open, and not where the command had closed it first (`READER_GONE`), since a command may end
 * without reading its input.
 */
export function inputWritten(stdin) {
  let failed;
  stdin.on('error', (error) => {
    if (!READER_GONE.has(error.code)) failed = error;
  });
  return {
    check: () => {
      if (failed !== undefined) throw failed;
    },
  };
}
