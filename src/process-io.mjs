import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { text } from 'node:stream/consumers';
import { configFoundFromAnyFolder, readConfig } from './config.mjs';
import { openBoard } from './open-board.mjs';
import { harnessLives, processIdentity, readProcess } from './harness-process.mjs';
import { processReading } from './receiver/harness-end.mjs';
import { harnessAbove } from './receiver/harness-parent.mjs';
import { sessionEnded, sessionProcessId } from './receiver/session-parent.mjs';
import { systemClock } from './system-clock.mjs';

/**
 * The signals that stop a receiver. SIGHUP is among them: agy sends it to a background command when
 * it ends, and a receiver whose terminal closed has no session left to wake.
 */
const RECEIVER_STOPS = ['SIGTERM', 'SIGINT', 'SIGHUP'];

/**
 * What a command run as its own process reaches: the board its configuration names, its standard
 * streams, the signals that ask it to stop, and, for a receiver, its session and the commands a
 * hand-over runs. A receiver's or a hook command's harness process is the first process above it
 * that is not a shell wrapping its command (`harnessAbove`), as this host names it
 * (`processIdentity`), read once. A receiver reads its process as `processReading` judges it: its
 * parent changing (`sessionEnded`), and, where a wrapper shell stands between them, whether that
 * harness identity still lives (`harnessLives`).
 * The board is opened once, at its first use, with the command's time limit where it gives one, and
 * `closeBoard` lets it go. The board is given this
 * command's file and this process's environment, which a local board starts its forwarder from
 * (`forwarderStarter`), with the configuration's file named so that it is found from any folder.
 *
 * @returns {import('./command.mjs').CommandIo & { env: Record<string, string | undefined>, harnessProcess: () => Promise<object | undefined>, receiverEffects: () => object, closeBoard: () => Promise<void> }}
 */
export function processIo() {
  let opened;
  const board = async ({ timeout } = {}) => (opened ??= openBoard(readConfig({ env: process.env, platform: process.platform, readFile: readFileSync, homedir: homedir() }), { env: configFoundFromAnyFolder(process.env, process.cwd()), clock: systemClock, running: process.argv[1], timeout }));
  let above;
  const harnessAboveThis = () => (above ??= harnessAbove(sessionProcessId(), readProcess));
  let identity;
  const harnessProcess = () => (identity ??= harnessAboveThis().then(({ harness }) => processIdentity(harness)));
  const processNow = async (signalled) => {
    const wrapped = (await harnessAboveThis()).wrappers.length > 0;
    const harness = wrapped ? await harnessLives(await harnessProcess()) : 'unknown';
    return processReading({ signalled, parentChanged: sessionEnded(), wrapped, harness });
  };
  const stopSignal = (signals = ['SIGTERM', 'SIGINT']) => {
    const stop = new AbortController();
    for (const signal of signals) process.once(signal, () => stop.abort());
    return stop.signal;
  };
  return {
    board,
    port: async (limit) => (await board(limit)).port,
    closeBoard: async () => { await opened?.close().catch(() => {}); },
    readFile: (file) => readFile(file, 'utf8'),
    writeFile: async (file, text) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
    },
    readStdin: async () => (process.stdin.isTTY ? '' : text(process.stdin)),
    emit,
    env: process.env,
    stopSignal,
    harnessProcess,
    receiverEffects: () => {
      const stopped = stopSignal(RECEIVER_STOPS);
      return { now: systemClock.now, sleep: systemClock.sleep, process: () => processNow(stopped.aborted), harnessProcess, run: runToItsEnd };
    },
  };
}

/** One JSON value on a line of its own, the form a command's every value takes on standard output. */
function jsonLine(value) {
  return `${JSON.stringify(value)}\n`;
}

/** Prints one JSON value on its own line of standard output. */
export function emit(value) {
  process.stdout.write(jsonLine(value));
}

/**
 * Prints a command's outcome on `to`'s standard output as one JSON value on its own line, or the
 * text an outcome carries for standard output alone, writes the outcome's standard error text, and
 * sets `to`'s exit status, leaving the process to end once its output is written.
 *
 * @param {import('./command.mjs').Outcome} outcome
 * @param {{ stdout: { write: (text: string) => unknown }, stderr: { write: (text: string) => unknown }, exitCode?: number }} to
 *   the process the command runs as, `process` itself where a command finishes
 */
export function finish({ exitCode, value, stderr, stdout }, to) {
  to.stdout.write(stdout ?? jsonLine(value));
  if (stderr !== undefined) to.stderr.write(stderr);
  to.exitCode = exitCode;
}

/**
 * Runs a hand-over's command with its output on this process's standard error, so the receiver's
 * own output stays one JSON value.
 *
 * @returns {Promise<{ status: number | string }>} its exit code, the signal that ended it, or the
 *   error code of a command that could not be started, such as `ENOENT` or `E2BIG`
 */
async function runToItsEnd([command, ...args]) {
  const status = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', process.stderr, process.stderr] });
    } catch (error) {
      resolve(error.code ?? error.message);
      return;
    }
    child.once('error', (error) => resolve(error.code ?? error.message));
    child.once('exit', (code, signal) => resolve(code ?? signal));
  });
  return { status };
}
