import { spawn } from 'node:child_process';
import { readFileSync, realpathSync, writeSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { isatty } from 'node:tty';
import { text } from 'node:stream/consumers';
import { copyAttachments } from './attachment-files.mjs';
import { configFoundFromAnyFolder, readConfig } from './config.mjs';
import { openBoard } from './open-board.mjs';
import { begunTurnsIn, keptReadsIn } from './receiver/kept-reads-folder.mjs';
import { harnessLives, processIdentity, readProcess, startOf } from './harness-process.mjs';
import { STARTER_ENV, STARTER_FD, starterDescriptor } from './receiver/detached.mjs';
import { RECEIVER_STOPS, processReading } from './receiver/harness-end.mjs';
import { harnessAbove, startedByTheHarness } from './receiver/harness-parent.mjs';
import { sessionEnded, sessionProcessId } from './receiver/session-parent.mjs';
import { systemClock } from './system-clock.mjs';
import { agyIdleness } from './agy/idle.mjs';
import { appendedEntries } from './turns/appended-entries.mjs';

/**
 * The two ways a command takes the signals that ask it to stop. A receiver takes `RECEIVER_STOPS` as `finishing`.
 *
 * - `finishing`: every such signal asks it to finish and record its end, however many come. A
 *   receiver stops this way. Whoever sends a stop twice, whether a harness, a terminal or a person, a
 *   receiver left to the default action at the second would end without recording its end, and a
 *   reader on another machine cannot look at the harness's process, so the record is all it has.
 *   The cost: no stop signal ends a receiver before it has finished; only a signal it does not
 *   handle does, such as SIGKILL or Ctrl-\'s SIGQUIT.
 * - `forcible`: each signal's first arrival asks it to finish, and a second of that same signal ends
 *   it at once with the default action, as a person who presses Ctrl-C twice means; a different stop
 *   signal after the first, such as SIGTERM after SIGINT, asks it to finish again rather than ending
 *   it. Every other command stops this way. The cost: a second of the same signal leaves its work
 *   unfinished, such as a forwarder's lease not given back.
 */
const STOPPING = {
  finishing: (signal, stop) => process.on(signal, stop),
  forcible: (signal, stop) => process.once(signal, stop),
};

/**
 * What a command run as its own process reaches: the board its configuration names, its standard
 * streams, the signals that ask it to stop, and, for a receiver, its session and the commands a
 * hand-over runs. A receiver's or a hook command's harness process is the first process above it
 * that is not a shell wrapping its command (`harnessAbove`), as this host names it
 * (`processIdentity`), read once. A receiver reads its process as `processReading` judges it: its
 * parent changing (`sessionEnded`), and, where a wrapper shell stands between them, whether that
 * harness identity still lives (`harnessLives`). A receiver given the harness process to watch, as
 * one its hook started apart from itself (`detach`), watches that identity alone, speaks to its
 * starter as `starterOf` says, and its hand-overs' output goes nowhere, as nothing reads its outputs
 * once it serves. The time of the event a door is run for is when the process its harness
 * started for it began (`startedByTheHarness`, `startOf`), read once.
 * The board is opened once, at its first use, with the command's time limit where it gives one, and
 * `closeBoard` lets it go. `stopAsked` says whether a signal has asked the command to stop, where it takes
 * one (`stopSignal`). The board is given this command's file and this process's environment, which a local
 * board starts its forwarder from (`forwarderStarter`), with the configuration's file named so that it is found from any folder.
 *
 * @returns {import('./command.mjs').CommandIo & { env: Record<string, string | undefined>, harnessProcess: () => Promise<object | undefined>, eventTime: () => Promise<number>, detach: (given: { input: string, harnessProcess: object }) => Promise<object>, receiverEffects: (how?: { watching?: object }) => object, keptReads: (member: import('./member-id.mjs').MemberId) => Promise<import('./receiver/read-door.mjs').KeptReads>, begunTurns: (member: import('./member-id.mjs').MemberId) => Promise<import('./receiver/read-door.mjs').KeptReads>, clock: import('./system-clock.mjs').Clock, closeBoard: () => Promise<void>, stopAsked: () => boolean }}
 */
export function processIo() {
  makeTerminalOutputsNow();
  let opened;
  let configured;
  let resolved;
  const boardEnv = () => (resolved ??= configFoundFromAnyFolder(process.env, () => process.cwd()));
  const config = () => (configured ??= readConfig({ env: boardEnv(), platform: process.platform, readFile: readFileSync, homedir: homedir() }));
  const board = async ({ timeout, signal } = {}) => (opened ??= openBoard(config(), { env: boardEnv(), clock: systemClock, running: process.argv[1], timeout, signal }));
  let above;
  const harnessAboveThis = () => (above ??= harnessAbove(sessionProcessId(), readProcess));
  let identity;
  let started;
  const harnessProcess = () => (identity ??= harnessAboveThis().then(({ harness }) => processIdentity(harness)));
  const processNow = async (signalled) => {
    const wrapped = (await harnessAboveThis()).wrappers.length > 0;
    const harness = wrapped ? await harnessLives(await harnessProcess()) : 'unknown';
    return processReading({ signalled, parentChanged: sessionEnded(), between: wrapped ? 'wrappers' : 'nothing', harness });
  };
  const stops = [];
  const stopSignal = (signals = ['SIGTERM', 'SIGINT'], stopping = STOPPING.forcible) => {
    const stop = new AbortController();
    for (const signal of signals) stopping(signal, () => stop.abort());
    stops.push(stop.signal);
    return stop.signal;
  };
  return {
    board,
    port: async (limit) => (await board(limit)).port,
    closeBoard: async () => { await opened?.close().catch(() => {}); },
    clock: systemClock,
    keptReads: async (member) => keptReadsIn(config(), member),
    begunTurns: async (member) => begunTurnsIn(config(), member),
    readFile: (file) => readFile(file, 'utf8'),
    writeFile: async (file, text) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
    },
    absolutePath: (file) => path.resolve(file),
    copyFiles: copyAttachments,
    entriesOf: appendedEntries,
    agyIdle: agyIdleness,
    readStdin: async () => (isatty(0) ? '' : text(process.stdin)),
    emit,
    env: process.env,
    stopSignal,
    stopAsked: () => stops.some(({ aborted }) => aborted),
    harnessProcess,
    eventTime: () => (started ??= harnessAboveThis().then((above) => startOf(startedByTheHarness(above, process.pid), systemClock.now))),
    detach: ({ input, harnessProcess: watching, command }) => startedApart([...commandApart(command), '--harness-process', JSON.stringify(watching)], input),
    receiverEffects: ({ watching } = {}) => {
      const stopped = stopSignal(RECEIVER_STOPS, STOPPING.finishing);
      const clock = { now: systemClock.now, sleep: systemClock.sleep };
      if (watching === undefined) return { ...clock, process: () => processNow(stopped.aborted), harnessProcess, run: (argv) => runToItsEnd(argv, standardOutput('stderr')), serving: () => {}, startedApart: false, starterReads: () => true };
      const watchedNow = async () => processReading({ signalled: stopped.aborted, parentChanged: sessionEnded(), between: 'detached', harness: await harnessLives(watching) });
      const starter = starterOf(process.env);
      return { ...clock, process: watchedNow, harnessProcess: async () => watching, run: (argv) => runToItsEnd(argv, 'ignore'), serving: starter.serves, startedApart: starter.apart, starterReads: starter.reads };
    },
  };
}

/** Each standard output `standardOutput` has made, by its name. */
const madeOutputs = {};

/**
 * This process's standard output or standard error, made at its first use with every error on it
 * ignored. Every write a command makes to either goes through here, so none ends the command: a
 * command whose output cannot be written, whose reader has gone or whose terminal was revoked, ends
 * with its own outcome's status, where an unhandled error would have ended it with 1, and a command
 * that runs on, such as a forwarder whose output file fails, goes on with its work. What it would
 * have written is lost, to an unwritable file as to a reader that has gone.
 *
 * A live reader that does not read still holds a command that has written more than its pipe takes,
 * until that reader reads or ends.
 *
 * @param {'stdout' | 'stderr'} name
 */
function standardOutput(name) {
  return (madeOutputs[name] ??= ignoringErrors(name === 'stdout' ? process.stdout : process.stderr));
}

function ignoringErrors(stream) {
  return stream.on('error', () => {});
}

/**
 * Makes now each standard output that is a terminal, so that how a command ends depends on nothing
 * a process that has died owned.
 *
 * libuv makes a stream on a terminal by opening the terminal again by its name. Once the process
 * holding the terminal has been killed, the terminal is revoked and that open never returns, so a
 * command that first wrote to its terminal then would never end (measured on macOS, Node 24); one
 * made while the terminal lives meets the revoked terminal as a failed write. Only a terminal is
 * opened again, so a pipe or a file is made at its first use, and standard input, which a command
 * reads only where it is not a terminal (`readStdin`), is never made on one.
 */
function makeTerminalOutputsNow() {
  for (const [descriptor, name] of [[1, 'stdout'], [2, 'stderr']]) if (isatty(descriptor)) standardOutput(name);
}

/** One JSON value on a line of its own, the form a command's every value takes on standard output. */
function jsonLine(value) {
  return `${JSON.stringify(value)}\n`;
}

/** Prints one JSON value on its own line of standard output. */
export function emit(value) {
  standardOutput('stdout').write(jsonLine(value));
}

/** This process as a command finishes on it: its standard outputs as `standardOutput` makes them, and its exit status. */
const THIS_PROCESS = {
  get stdout() { return standardOutput('stdout'); },
  get stderr() { return standardOutput('stderr'); },
  set exitCode(code) { process.exitCode = code; },
  exit: () => process.exit(),
};

/**
 * Ends a command run as its outcome says. Where the run gave up on work still waiting (`gaveUp`),
 * as a read step whose deadline came while the board had not answered, the process ends once both
 * standard outputs are written, with the same exit status and outputs it would have ended with by
 * itself, so a harness waiting for it is not held by a request nobody waits on. The board is not
 * closed then: closing waits for a connection still being made. Every other run closes the board,
 * then finishes; where it was asked to stop, its process then ends once both outputs are written too, as
 * nothing it leaves, such as a connect the server has not answered, is waited for by then.
 *
 * @param {import('./command.mjs').Outcome} outcome
 * @param {{ closeBoard: () => Promise<void>, stopAsked: () => boolean }} io
 * @param {typeof THIS_PROCESS} [to] where the command finishes, this process unless given
 */
export async function ended(outcome, io, to = THIS_PROCESS) {
  if (outcome.gaveUp !== true) await io.closeBoard();
  finish(outcome, to);
  if (outcome.gaveUp !== true && !io.stopAsked()) return;
  await Promise.all([to.stdout, to.stderr].map((stream) => new Promise((resolve) => stream.write('', resolve))));
  to.exit();
}

/**
 * Prints a command's outcome on `to`'s standard output as one JSON value on its own line, or the
 * text an outcome carries for standard output alone, writes the outcome's standard error text, and
 * sets `to`'s exit status, leaving the process to end once its output is written.
 *
 * @param {import('./command.mjs').Outcome} outcome
 * @param {{ stdout: { write: (text: string) => unknown }, stderr: { write: (text: string) => unknown }, exitCode?: number }} [to]
 *   where the command finishes, this process unless given
 */
export function finish({ exitCode, value, stderr, stdout }, to = THIS_PROCESS) {
  to.stdout.write(stdout ?? jsonLine(value));
  if (stderr !== undefined) to.stderr.write(stderr);
  to.exitCode = exitCode;
}

/** What is started apart: this command as it was run, or the one named, from the file beside this one's. */
function commandApart(command) {
  const [, file, ...args] = process.argv;
  return command === undefined ? [file, ...args] : [path.join(path.dirname(realpathSync(file)), `${command.name}.mjs`), ...command.args];
}

/**
 * Starts a command as a process apart from this one, with `input` on its standard input,
 * and waits until it says it serves (`starterOf`) or ends first.
 *
 * It runs in a session of its own because Codex ends a hook's whole process group with SIGKILL at
 * the hook's timeout (measured on 0.170.0), and the receiver must outlive that. Its outputs are pipes
 * to this process alone, so a harness that waits for this process's outputs to close, as Codex does,
 * is not held by it.
 *
 * @param {string[]} args the command's file and its arguments
 * @param {string} input
 * @returns {Promise<{ serving: true } | { status: number | null, signal: string | null, stdout: string, stderr: string }>}
 *   `serving` once it serves, letting it go on alone; otherwise its exit status or the signal that
 *   ended it, and what it printed on each output
 */
function startedApart(args, input) {
  const copy = spawn(process.execPath, args, { detached: true, env: { ...process.env, [STARTER_ENV]: String(STARTER_FD) }, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
  const printed = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr']) copy[stream].on('data', (chunk) => { printed[stream] += chunk; });
  copy.stdin.on('error', () => {});
  copy.stdin.end(input);
  return new Promise((resolve) => {
    createInterface({ input: copy.stdio[STARTER_FD] }).on('line', (line) => {
      if (line !== SERVING) return;
      for (const stream of copy.stdio) stream?.destroy();
      copy.unref();
      resolve({ serving: true });
    });
    copy.once('error', (error) => resolve({ status: null, signal: error.code ?? error.message, ...printed }));
    copy.once('close', (status, signal) => resolve({ status, signal, ...printed }));
  });
}

/** What a receiver started apart says to its starter: that it serves, or that it is ending, which only a starter still reading takes. */
const [SERVING, ENDING] = ['serving', 'ending'];

/**
 * The hook that started this receiver apart from itself, on the descriptor `env` names
 * (`starterDescriptor`). `serves` tells it the receiver serves; `reads` says whether it still takes
 * a write, which it does not once it has ended. The descriptor stays open for the receiver's life,
 * so nothing else the receiver opens can take its number. Whether the starter hears the receiver is
 * the core's to decide from these (`starterHears`). A receiver given no descriptor is not started
 * apart, and writes none.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{ apart: boolean, serves: () => void, reads: () => boolean }}
 */
function starterOf(env) {
  const fd = starterDescriptor(env);
  if (fd === undefined) return { apart: false, serves: () => {}, reads: () => true };
  const told = (word) => {
    try {
      writeSync(fd, `${word}\n`);
      return true;
    } catch {
      return false;
    }
  };
  return { apart: true, serves: () => { told(SERVING); }, reads: () => told(ENDING) };
}

/**
 * Runs a hand-over's command with its output on `output`: this process's standard error, so the
 * receiver's own output stays one JSON value, or nowhere, for a receiver whose outputs nobody reads
 * once it serves. Nowhere is not the same as a closed pipe: `codex queue` queues its message and then
 * exits 101 when its output is a pipe nobody reads (measured on 0.170.0), which the receiver would
 * take for a failed hand-over and hand the message again.
 *
 * @returns {Promise<{ status: number | string }>} its exit code, the signal that ended it, or the
 *   error code of a command that could not be started, such as `ENOENT` or `E2BIG`
 */
async function runToItsEnd([command, ...args], output) {
  const status = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', output, output] });
    } catch (error) {
      resolve(error.code ?? error.message);
      return;
    }
    child.once('error', (error) => resolve(error.code ?? error.message));
    child.once('exit', (code, signal) => resolve(code ?? signal));
  });
  return { status };
}
