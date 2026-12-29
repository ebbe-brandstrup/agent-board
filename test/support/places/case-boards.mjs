import { readFile } from 'node:fs/promises';
import { eventually, WATCHDOG_MS } from '../values/watchdog.mjs';
import { saidIn } from './run-board.mjs';

/** The wake interval of a case's board where the case gives none: short, so cases with several wakes stay quick. */
export const CASE_WAKE_INTERVAL_MS = 250;

/** A length of time no wait of a case lasts. */
export const BEYOND_THE_WATCHDOG_MS = 10 * WATCHDOG_MS;

/**
 * The leases of a board whose forwarder's lease lapses only where the case has it lapse
 * (`lapseForwarderLease`), so neither how long a forwarder takes to claim the board nor how long the case
 * takes to its next step decides what the case sees. For a case about a forwarder a command starts, or
 * one that stops. It is not every board's: a wait asks after its forwarder each quarter of the lease, so
 * on such a board a command that waits as its forwarder ends does not notice within the case.
 */
export const LAPSES_ONLY_WHEN_TOLD = Object.freeze({ forwarder: BEYOND_THE_WATCHDOG_MS });

/**
 * Waits for a started forwarder's first whole line in its output file, or for it to exit.
 *
 * @param {string} output the file the forwarder prints to
 * @param {{ child: import('node:child_process').ChildProcess }} started the forwarder, as `startWatched` started it
 * @param {object} expected the line it must begin with, as a value without the version it carries
 * @param {AbortSignal} signal ends the wait
 * @throws {Error} where it exits first, or its first line is not `expected`
 */
export async function beganWith(output, started, expected, signal) {
  const ended = () => started.child.exitCode !== null || started.child.signalCode !== null;
  const text = await eventually(signal, () => readFile(output, 'utf8'), (written) => written.includes('\n') || ended(), 'the forwarder says what it forwards, or exits');
  if (!text.includes('\n')) throw new Error(`board forward exited ${started.child.exitCode ?? started.child.signalCode} before it started: ${text}`);
  const [line] = text.split('\n');
  if (JSON.stringify(saidIn(line)) !== JSON.stringify(expected)) throw new Error(`the forwarder began with ${line}, not ${JSON.stringify(expected)}`);
}
