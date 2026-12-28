import { setTimeout as wait } from 'node:timers/promises';

/**
 * @typedef {object} Clock the one way anything in the board reads the time or waits
 * @property {() => number} now milliseconds since the epoch
 * @property {(ms: number, options?: { signal?: AbortSignal }) => Promise<void>} sleep resolves after
 *   `ms` milliseconds, or rejects with an `AbortError` once `signal` aborts
 */

/** The longest a timer of the runtime waits; one given longer ends at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** The lengths of the timers that together wait `ms` milliseconds, one after another. */
export function* timersOf(ms) {
  let left = ms;
  for (; left > LONGEST_TIMER_MS; left -= LONGEST_TIMER_MS) yield LONGEST_TIMER_MS;
  yield left;
}

/**
 * The machine's clock. This is the only module that reads the machine's time or waits on a timer of
 * its own; every other part is given a `Clock`, so a test can give it one it moves itself.
 *
 * @type {Clock}
 */
export const systemClock = Object.freeze({
  now: () => Date.now(),
  sleep: async (ms, { signal } = {}) => {
    for (const length of timersOf(ms)) await wait(length, undefined, { signal });
  },
});
