import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { commandPath } from './commands.mjs';
import { NO_CASE, settles } from '../values/watchdog.mjs';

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
 * mid-case, ends with it. It runs in the folder `cwd`, the test's own where not given.
 *
 * @returns {Promise<{ status: number | null, signal: string | null, stdout: string, stderr: string }>}
 * @throws {Error} where it has not ended within the watchdog; it is then killed
 */
export async function runProcess(command, args, { env, stdin, cwd }) {
  const started = await startSupervised(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const { supervisor } = started;
  const [stdout, stderr] = [textOf(supervisor.stdout), textOf(supervisor.stderr)];
  const closed = once(supervisor, 'close');
  supervisor.stdin.end(stdin ?? '');
  try {
    const [status, signal] = await settles(NO_CASE, closed, `${command} ${args.join(' ')} ends`);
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

/** @param {import('node:stream').Readable} stream @returns {Promise<string>} everything the stream gives until it ends, as UTF-8 text */
export async function textOf(stream) {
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
 * Kills process `pid` with SIGKILL where it still runs, for a process a case's command started
 * outside the supervisor, such as the receiver a stand-in session's hook ran.
 *
 * @param {number} pid
 * @throws {Error} any failure to signal it but its having ended
 */
export function killIfRunning(pid) {
  signalled(pid, 'SIGKILL');
}

/** Sends `signal` to process `pid`, where it still runs, as `ChildProcess#kill` does. @returns {boolean} whether it was sent */
function signalled(pid, signal) {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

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
 * Runs every step of a cleanup, one after another in the order given, whatever the steps before it
 * did, so a step that throws does not leave the later ones undone, such as a board whose port fails
 * to close still having its forwarders stopped.
 *
 * @param {(() => unknown)[]} steps
 * @throws the first failure among them, once every step has run
 */
export async function allInTurn(steps) {
  const failures = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}
