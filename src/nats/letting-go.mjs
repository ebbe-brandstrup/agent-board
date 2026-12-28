import { BoardRefusal } from '../refusal.mjs';
import { onceAborted } from './failures.mjs';

/**
 * How long a run past its end goes on letting go of what it holds on the board, a view's name, a forwarder's
 * record or a receiver's place as its member's waiter: until one request wait (`timing.requestWait`) after its
 * stop, or its deadline where that comes first, however much it holds. That is how long
 * the board gives a server to answer before it takes a request as unanswered, so a server that answers has let
 * all of it go, and leaves nothing for the next run to wait out, while one that is silent holds the end no
 * longer. What is not let go by then lapses by itself, a view by its inactivity, and a record or a waiter by its lease.
 *
 * Work under way as the run ends is bounded from then. A run that has neither a stop nor a deadline come lets go of
 * things in its own time, which this does not bound.
 *
 * @param {{ clock: import('../system-clock.mjs').Clock, requestWait: number, signal?: AbortSignal, deadline?: number }} timing
 *   `signal` stops the run, where it can be stopped, and `deadline` is its time limit on `clock`, where it has one
 * @param {AbortSignal} [closing] the closing of the connection it is for, where it is for one, after which nothing
 *   stays registered on `signal`, which a run that makes many connections keeps
 * @returns {(work: Promise<unknown>) => Promise<unknown>} what `work` settles as, or undefined where the time
 *   passes first
 */
export function lettingGoBy({ clock, requestWait, signal, deadline = Infinity }, closing) {
  let until = deadline + requestWait;
  onceAborted(closing, onceAborted(signal, () => { until = Math.min(until, clock.now() + requestWait); }));
  return async (work) => {
    const settled = new AbortController();
    const passed = Promise.withResolvers();
    const waitItOut = () => { if (until !== Infinity) clock.sleep(Math.max(0, until - clock.now()), { signal: settled.signal }).then(passed.resolve, () => {}); };
    if (!signal?.aborted) waitItOut();
    const leave = onceAborted(signal, waitItOut);
    try {
      return await Promise.race([work, passed.promise]);
    } finally {
      leave();
      settled.abort();
    }
  };
}

/**
 * The operations of a command that goes on past its end to record it, each bounded as `lettingGoBy` says and
 * refused `no-board` where that time passes first, since what the server would have answered is then not known.
 *
 * @param {Parameters<typeof lettingGoBy>[0]} timing
 * @param {string} where the board, as the refusal names it
 * @returns {<T>(work: Promise<T>) => Promise<T>}
 */
export function finishingBy(timing, where) {
  const within = lettingGoBy(timing);
  return async (work) => {
    const settled = await within(work.then((value) => ({ value })));
    if (settled === undefined) throw new BoardRefusal('no-board', `the NATS board at ${where} left the command unanswered for ${timing.requestWait} milliseconds past its stop or its time limit`);
    return settled.value;
  };
}
