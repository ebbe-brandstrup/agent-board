import { onceAborted } from './failures.mjs';

/**
 * How long a stopped run goes on letting go of what it holds on the board, a view's name or a forwarder's
 * record: until one request wait (`timing.requestWait`) after its stop, however much it holds. That is how long
 * the board gives a server to answer before it takes a request as unanswered, so a server that answers has let
 * all of it go, and leaves nothing for the next run to wait out, while one that is silent holds the stop no
 * longer. What is not let go by then lapses by itself, a view by its inactivity and a record by its lease.
 *
 * A run that is not stopped lets go of things in its own time, which this does not bound.
 *
 * @param {{ clock: import('../system-clock.mjs').Clock, requestWait: number, signal?: AbortSignal }} timing
 *   `signal` stops the run, where it can be stopped
 * @param {AbortSignal} [closing] the closing of the connection it is for, where it is for one, after which nothing
 *   stays registered on `signal`, which a run that makes many connections keeps
 * @returns {(work: Promise<unknown>) => Promise<unknown>} what `work` settles as, or undefined where the time
 *   passes first
 */
export function lettingGoBy({ clock, requestWait, signal }, closing) {
  let until;
  onceAborted(closing, onceAborted(signal, () => { until = clock.now() + requestWait; }));
  return async (work) => {
    if (until === undefined) return work;
    const over = new AbortController();
    try {
      return await Promise.race([work, clock.sleep(Math.max(0, until - clock.now()), { signal: over.signal })]);
    } finally {
      over.abort();
    }
  };
}
