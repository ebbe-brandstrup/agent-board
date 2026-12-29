import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, constants, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { commandPath } from './commands.mjs';
import { NO_CASE, eventually, settles } from '../values/watchdog.mjs';
import { isAnEndedReader } from '../values/ended-reader.mjs';
import { stoppedInEveryThread } from '../values/process-states.mjs';
import { helpArgsFor, isAccountedFor } from '../values/named-refusals.mjs';
import { processIdentity, THIS_HOST } from '../../../src/harness-process.mjs';

export { allInTurn } from '../values/in-turn.mjs';

/**
 * Runs `board` with `args` in `env`, with `input.stdin`, where given, on its standard input.
 *
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>}
 */
export async function runBoard(args, env, input) {
  return runCommand('board', args, env, input);
}

/**
 * Runs the package's command `name` with `args` in `env`, with `stdin` on its standard input, in the folder `cwd`, the
 * test's own where not given.
 *
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>}
 * @throws {Error} where the command fails in a way its contract does not tell of (`isAccountedFor`): a refusal
 *   whose code the contract leaves out, or an end that is not recognised, such as a crash
 */
export async function runCommand(name, args, env, { stdin, cwd } = {}) {
  const ended = await runProcess(process.execPath, [commandPath(name), ...args], { env, stdin, cwd });
  if (ended.status === 0 || isAccountedFor(name, ended, await helpOf(name, helpArgsFor(name, args)))) return ended;
  throw new Error(`${[name, ...args].join(' ')} exited ${ended.status} with no refusal its contract names, nor any other end recognised: ${ended.stdout}${ended.stderr}`);
}

const helps = new Map();

/** What `name` prints for `args`, which ask for its contract; run once in a file, as the contract is the same at every run. */
function helpOf(name, args) {
  const asked = [name, ...args].join(' ');
  if (!helps.has(asked)) helps.set(asked, runProcess(process.execPath, [commandPath(name), ...args], { env: {} }));
  return helps.get(asked);
}

/**
 * Runs `command` with `args` in `env`, with `stdin` on its standard input, to its end, started as
 * `startWatched` starts a command, so a run the test's file leaves behind, killed mid-case, ends
 * with it. It runs in the folder `cwd`, the test's own where not given.
 *
 * @returns {Promise<{ status: number | null, signal: string | null, stdout: string, stderr: string }>}
 *   the command's own exit status, or the signal that ended it, and what it printed
 * @throws {Error} where it has not ended within the watchdog; it is then killed
 */
export async function runProcess(command, args, { env, stdin, cwd }) {
  const { child, ready } = spawnWatched(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const [stdout, stderr] = [textOf(child.stdout), textOf(child.stderr)];
  const closed = once(child, 'close');
  child.stdin.on('error', ignoringAnEndedReader);
  child.stdin.end(stdin ?? '');
  try {
    await ready;
    const [status, signal] = await settles(NO_CASE, closed, `${command} ${args.join(' ')} ends`);
    return { status, signal, stdout: await stdout, stderr: await stderr };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

/** A command that ends without reading all of its standard input leaves the rest unread, as it would in a pipeline. */
function ignoringAnEndedReader(error) {
  if (!isAnEndedReader(error)) throw error;
}

/**
 * @returns {{ status: number, value: object }} the run's exit status and the one JSON value `board` printed, without its version
 * @throws {Error} where it printed no JSON value, or one that carries no version
 */
export function valueOf({ status, stdout, stderr }) {
  try {
    return { status, value: saidIn(stdout) };
  } catch (error) {
    throw new Error(`exit ${status}: ${error.message}${stderr}`);
  }
}

/**
 * What one value `board` printed says, without the version every such value carries.
 *
 * @param {string} printed the value's JSON
 * @returns {object}
 * @throws {Error} giving `printed`, where it is not JSON or carries no version
 */
export function saidIn(printed) {
  const { version, ...said } = parsed(printed);
  if (!Number.isInteger(version)) throw new Error(`board printed a value with no version: ${printed}`);
  return said;
}

function parsed(printed) {
  try {
    return JSON.parse(printed);
  } catch {
    throw new Error(`board printed no JSON value: ${printed}`);
  }
}

/** Whether `file` is a file this process may run. */
export function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** @param {import('node:stream').Readable} stream @returns {Promise<string>} everything the stream gives until it ends, as UTF-8 text */
export async function textOf(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Starts `command` with `args`, as the test's own child, so that it ends with the test's file: when
 * the file ends, crashes or is killed from outside, even with SIGKILL, or its process group is hung
 * up, the command is killed with SIGKILL, which ends it even where it ignores SIGTERM and SIGHUP, a
 * case has stopped it with SIGSTOP, or its loop never yields. Every process a test runs past the call
 * that started it is started here, and `runProcess` runs every other one through it.
 *
 * The command is run by `/bin/sh`, which first starts a watcher in the background and then replaces
 * itself with the command, so the command keeps the shell's process id and is the test's child, with
 * no process between them. The watcher ignores the signals a terminal sends a process group, holds
 * the other end of a lifeline, the started process's file descriptor 3, which the command does not
 * get, and says `watching` on it once it runs; this resolves only then, so no case can stop or signal
 * the shell before a watcher is beside it. When the command ends, the test writes `ended` on the
 * lifeline and closes it, and the watcher ends without signalling anything. When the lifeline closes
 * with nothing written, as it does when the test's process ends however it ends, the watcher kills
 * the command, unless `ps` shows the watcher's parent is no longer the command, as it is not once the
 * command has ended, so a process id the system has given to another process since is not signalled.
 *
 * A watcher that is a Node process does the same at the cost of a second Node start per command,
 * the largest cost of a case that runs commands; a lifeline the command itself watches, loaded into
 * its own process, does not end a command that is stopped or whose loop never yields. The shell may
 * set `PWD` to the folder it runs in, and other shell variables, in the command's environment; the
 * package reads none of them.
 *
 * @param {string} command a program on the path, or a path to one
 * @param {string[]} args
 * @param {{ env: object, stdio: [unknown, unknown, unknown], cwd?: string, ownGroup?: boolean }} options the command's
 *   environment, its standard input and outputs as `spawn` takes them, the folder it runs in, the
 *   test's own where not given, and whether it runs in a session and process group of its own, led
 *   by the command, as a shell with job control starts a job, rather than in the test's. The
 *   watcher is then in the command's group, and ignores the signals a terminal sends it.
 * @returns {Promise<{ pid: number, child: import('node:child_process').ChildProcess, exited: Promise<unknown>,
 *   kill: (signal: string) => boolean, stop: () => Promise<void> }>} `pid` is the command's own;
 *   `kill` signals it while it runs, so a case can stop, resume or end it; `child` is the command,
 *   with its standard streams, whose outputs hold all it printed until the caller reads them, though it
 *   ended before this resolved, and `exited` resolves with its exit status or the signal that ended
 *   it. A program the shell cannot run, one not found or a file that is not executable, ends with
 *   the shell's exit status for it, 126 or 127, and its reason on standard error.
 * @throws {Error} where `/bin/sh` could not be started, or its watcher did not say it runs within the
 *   watchdog; what was started is then killed
 */
export async function startWatched(command, args, { env, stdio, cwd, ownGroup = false }) {
  const { child, exited, ready } = spawnWatched(command, args, { env, cwd, stdio, ownGroup });
  keepWhatItPrints(child);
  await ready;
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  const kill = (signal) => !ended() && child.kill(signal);
  const stop = () => stopped({ kill, ended, exited }, `${command} ${child.pid}`);
  return { pid: child.pid, child, exited, kill, stop };
}

/**
 * Has a started command's piped outputs kept for whoever reads them later. Node drains an output nobody
 * reads once the process has exited, so a stream of this process's own takes each and stands in its place.
 */
function keepWhatItPrints(child) {
  for (const output of ['stdout', 'stderr']) if (child[output] !== null) child[output] = child[output].pipe(new PassThrough());
}

/**
 * `env` with a state folder of the test run's own, `XDG_STATE_HOME`, where it names no board and its
 * state folder would otherwise be the developer's: where it is unset or is the one this test process
 * was given. A board named by `BOARD_CONFIG` keeps its state in `BOARD_STATE`, which the command
 * refuses to run without, so only a command of the user's own board can reach the developer's state
 * folder, and this keeps it out. One that names a folder of its own keeps it. The folder is made at
 * the first command and removed as the test process exits.
 */
function withTheTestsOwnState(env) {
  if (env?.BOARD_CONFIG || env?.XDG_STATE_HOME !== process.env.XDG_STATE_HOME) return env;
  return { ...env, XDG_STATE_HOME: (testsOwnState ??= madeForThisRun()) };
}

/** The test's own state folder where `env`, as `withTheTestsOwnState` gave it, names it, which the watcher removes once the test process is gone; '' where `env` names a folder of its own. */
function ownStateIn(env) {
  return env?.XDG_STATE_HOME !== undefined && env.XDG_STATE_HOME === testsOwnState ? testsOwnState : '';
}

let testsOwnState;

function madeForThisRun() {
  const folder = mkdtempSync(path.join(tmpdir(), 'board-test-state-'));
  process.once('exit', () => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/**
 * Spawns `command` as `startWatched` describes, and returns at once, so a caller can take its
 * output before it can end: a stream nothing reads when its process exits is drained and lost.
 *
 * @returns {{ child: import('node:child_process').ChildProcess, exited: Promise<unknown>, ready: Promise<void> }}
 *   `ready` resolves once the watcher runs, and rejects, with what was started killed, where it does
 *   not within the watchdog or `/bin/sh` could not be started
 */
function spawnWatched(command, args, { env, stdio, cwd, ownGroup = false }) {
  const given = withTheTestsOwnState(env);
  const child = spawn('/bin/sh', ['-c', STARTS_THE_COMMAND, 'sh', WATCHER, ownStateIn(given), command, ...args], { env: given, cwd, stdio: [...stdio, 'pipe'], detached: ownGroup });
  const exited = once(child, 'exit');
  const lifeline = child.stdio[3];
  lifeline.on('error', ignoringAnEndedReader);
  child.once('exit', () => { if (lifeline.writable) lifeline.end(`${ENDED}\n`); });
  const ready = (async () => {
    try {
      await settles(NO_CASE, once(child, 'spawn'), `the shell that runs ${command} starts`);
      await settles(NO_CASE, watcherRuns(lifeline, exited), `the watcher of ${command} runs`);
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    }
  })();
  ready.catch(() => {});
  return { child, exited, ready };
}

/**
 * Resolves once the watcher has said `WATCHING` on the lifeline, or the command has ended first.
 *
 * @throws {Error} where the watcher said anything else
 */
async function watcherRuns(lifeline, exited) {
  const said = await Promise.race([once(lifeline, 'data').then(String), exited.then(() => undefined)]);
  if (said !== undefined && said !== `${WATCHING}\n`) throw new Error(`the watcher said ${JSON.stringify(said)}, not ${WATCHING}`);
}

/** What the watcher says on a command's lifeline once it runs. */
const WATCHING = 'watching';

/** What the test writes on a command's lifeline once the command has ended, so its watcher ends without killing anything. */
const ENDED = 'ended';

/**
 * The watcher's script, run by a shell of its own with the command's process id as `$1`, as
 * `startWatched` describes it, and as `$2` the test's own state folder, which it removes where the
 * test process went without ending its command, as its exit handler then never ran.
 */
const WATCHER = [
  "trap '' HUP INT TERM QUIT",
  `echo ${WATCHING} >&3`,
  'IFS= read -r said <&3',
  `[ "$said" = ${ENDED} ] && exit 0`,
  'parent=$(ps -o ppid= -p $$ 2>/dev/null)',
  '[ -n "$parent" ] && [ $((parent)) -ne "$1" ] || kill -KILL "$1"',
  '[ -z "$2" ] || rm -rf "$2"',
].join('\n');

/**
 * The started shell's script: the watcher, `$1`, given the test's own state folder, `$2`, in the
 * background with no standard streams of the test's, then the command in the shell's place, without
 * the lifeline.
 */
const STARTS_THE_COMMAND = 'watcher=$1; state=$2; shift 2; /bin/sh -c "$watcher" watcher $$ "$state" </dev/null >/dev/null 2>&1 & exec "$@" 3<&-';

/**
 * @param {number} pid
 * @returns {Promise<boolean>} whether process `pid` runs, as this host reads its processes
 *   (`THIS_HOST`): false where none has the id, or the one that has it has ended and waits for its
 *   parent to collect it, a zombie, which a signal would still reach
 * @throws {Error} where this host cannot read the process, saying why
 */
export async function isRunning(pid) {
  const observed = await THIS_HOST.observe(pid);
  if ('unreadable' in observed) throw new Error(`whether process ${pid} runs cannot be read here: ${observed.unreadable}`);
  return observed.running;
}

/**
 * Whether a process is stopped, as by SIGSTOP, in every one of its threads (`stoppedInEveryThread`).
 * On Linux `ps` gives each thread's state (`-L`), since there a process's own state is its first
 * thread's alone; elsewhere it gives the process's state.
 *
 * @param {number} pid
 * @returns {Promise<boolean>} false where no process has the id
 */
export async function isStopped(pid) {
  return stoppedInEveryThread(await threadStatesOf(pid));
}

/** The state `ps` reports for each thread of process `pid` on Linux, or for the process elsewhere; none where there is no such process. */
async function threadStatesOf(pid) {
  const eachThread = process.platform === 'linux' ? ['-L'] : [];
  return statesListed(await runProcess('ps', [...eachThread, '-o', 'stat=', '-p', String(pid)], { env: process.env }));
}

/** @returns {Promise<string>} the state `ps` reports for process `pid` (`ps -o stat=`), the one line it prints; empty where there is no such process */
export async function processStateOf(pid) {
  return (await runProcess('ps', ['-o', 'stat=', '-p', String(pid)], { env: process.env })).stdout.trim();
}

/** The states a `ps -o stat=` run listed, one a line. */
const statesListed = ({ stdout }) => stdout.split('\n').map((line) => line.trim()).filter(Boolean);

/**
 * Kills with SIGKILL a process a case's command started, where its id is still held by that
 * process: one whose start, as `processIdentity` reads it, is the start recorded when it started.
 * An id the system has given to another process since is left alone, and so is a record without its
 * start.
 *
 * The check and the signal are two system calls, and no platform offers one that does both. A
 * process that exits between them, with its id given at once to another, would receive the signal.
 *
 * @param {{ pid: number, startedAt?: string }} started the process's id and its start, as recorded when it started
 * @returns {Promise<boolean>} whether the signal was sent
 * @throws {Error} any failure to signal it but its having ended
 */
export async function killIfStill({ pid, startedAt }) {
  if (startedAt === undefined || (await processIdentity(pid))?.startedAt !== startedAt) return false;
  return signalled(pid, 'SIGKILL');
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
 * Asks a started command to stop: SIGCONT, so a paused one hears it, then SIGTERM. Resolves once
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
 * Ends a command `startWatched` started and every process below it that still runs, such as the
 * receivers a harness's stand-in or a hook's shell started, and resolves once each has ended, so
 * none goes on writing to a board the case then removes. Each process is stopped as it is found, so
 * none starts another while the rest are looked for, and all are then killed. A command that has
 * already ended is left alone, with whatever it left running, as its id may be another process's.
 *
 * @param {{ pid: number, child: import('node:child_process').ChildProcess, exited: Promise<unknown> }} started
 */
export async function endWithItsDescendants({ pid, child, exited }) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await endProcessTree(pid);
  await exited;
}

/**
 * Ends process `pid`, one the test did not start itself but holds the id of, such as the program a
 * terminal's window runs, and every process below it, as `endWithItsDescendants` ends a started
 * command's, and resolves once each has ended. A process that has ended and waits for its parent to
 * collect it counts as ended.
 *
 * @param {number} pid
 */
export async function endProcessTree(pid) {
  const found = await stoppedTree(pid);
  for (const each of found) signalled(each, 'SIGKILL');
  await eventually(NO_CASE, async () => (await Promise.all(found.map(isRunning))).some(Boolean), (anyRuns) => !anyRuns, `${pid} and every process below it have ended`);
}

/** Stops process `pid` and every process below it, each as it is found, so none starts another while the rest are looked for. @returns {Promise<number[]>} their ids */
async function stoppedTree(pid) {
  const found = [];
  for (let next = [pid]; next.length > 0; next = (await Promise.all(next.map(childrenOf))).flat()) {
    for (const each of next) signalled(each, 'SIGSTOP');
    found.push(...next);
  }
  return found;
}

/** The ids of process `pid`'s children; `pgrep` exits 1 where it has none. */
async function childrenOf(pid) {
  const { status, stdout, stderr } = await runProcess('pgrep', ['-P', String(pid)], { env: process.env });
  if (status === 1) return [];
  if (status !== 0) throw new Error(`pgrep could not list the children of ${pid}: ${stderr}`);
  return stdout.split('\n').filter(Boolean).map(Number);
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
