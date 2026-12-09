import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';

/** Lets the work already queued on the event loop run; it waits no length of time. */
export const otherWorkFirst = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Work beside the code under test that counts each turn of the event loop it is given, from its
 * start until `stop`, so a case shows that a wait let other work run without timing anything.
 *
 * @returns {{ stop: () => number }} `stop` ends the work and returns the turns it was given
 */
export function workBeside() {
  let turns = 0;
  let running = true;
  const turn = () => {
    if (!running) return;
    turns += 1;
    setImmediate(turn);
  };
  setImmediate(turn);
  return { stop: () => { running = false; return turns; } };
}

/**
 * A clock a case moves itself. `sleep(ms)` lets the work already queued run, then moves the time on
 * by `ms`, so a loop that waits makes progress, other work runs between its turns, and an hour
 * passes in a moment. `advance(ms)` moves the time on from outside.
 *
 * @param {number} [start] the time it starts at, milliseconds since the epoch
 * @param {{ until?: number }} [options] `until`: the time past which a sleep throws, so a wait that
 *   never ends fails the case by assertion where it would otherwise loop for ever
 * @returns {import('../src/system-clock.mjs').Clock & { advance: (ms: number) => void, slept: number[] }}
 *   `slept` holds the length of each sleep, in order
 */
export function virtualClock(start = msOfTime('2026-12-08T10:00:00.000Z'), { until = Infinity } = {}) {
  let time = start;
  const slept = [];
  return {
    now: () => time,
    slept,
    advance: (ms) => { time += ms; },
    sleep: async (ms, { signal } = {}) => {
      signal?.throwIfAborted();
      if (time + ms > until) throw new Error(`the clock was slept past ${timeText(until)}: a wait that never ends`);
      slept.push(ms);
      await otherWorkFirst();
      signal?.throwIfAborted();
      time += ms;
    },
  };
}

/**
 * A virtual clock that fails the case by assertion once slept `limit` past its start, for a case
 * that waits for something the code under test should have brought about within that time.
 *
 * @param {number} [limit] milliseconds, ten virtual minutes by default
 * @param {number} [start]
 */
export function boundedClock(limit = 600_000, start = msOfTime('2026-12-08T10:00:00.000Z')) {
  return virtualClock(start, { until: start + limit });
}

/** The machine's own clock with every lease at its default, for cases that run real processes' code in this one. */
export const systemTiming = timingOf(undefined, systemClock);
