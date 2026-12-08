import { setImmediate as otherWorkFirst } from 'node:timers/promises';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';

/**
 * A clock a case moves itself. `sleep(ms)` lets the work already queued run, then moves the time on
 * by `ms`, so a loop that waits makes progress, other work runs between its turns, and an hour
 * passes in a moment. `advance(ms)` moves the time on from outside.
 *
 * @param {number} [start] the time it starts at, milliseconds since the epoch
 * @returns {import('../src/system-clock.mjs').Clock & { advance: (ms: number) => void, slept: number[] }}
 *   `slept` holds the length of each sleep, in order
 */
export function virtualClock(start = Date.parse('2026-12-08T10:00:00.000Z')) {
  let time = start;
  const slept = [];
  return {
    now: () => time,
    slept,
    advance: (ms) => { time += ms; },
    sleep: async (ms, { signal } = {}) => {
      signal?.throwIfAborted();
      slept.push(ms);
      await otherWorkFirst();
      signal?.throwIfAborted();
      time += ms;
    },
  };
}

/** The machine's own clock with every lease at its default, for cases that run real processes' code in this one. */
export const systemTiming = timingOf(undefined, systemClock);
