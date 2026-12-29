import { TimeoutError } from '@nats-io/nats-core';
import { BoardRefusal } from '../refusal.mjs';
import { onceAborted, stopOfTheRun } from './failures.mjs';

/** @returns {boolean} whether `error` says the server left a request unanswered in time */
export function isUnansweredInTime(error) {
  return error instanceof TimeoutError || error?.cause instanceof TimeoutError;
}

/** A request the server left unanswered for as long as it is asked again, over a connection that stayed open. */
export class NeverAnswered extends BoardRefusal {
  constructor(within) {
    super('no-board', `the board's server has left a request unanswered for ${within} milliseconds, over a connection that is open`);
  }
}

/**
 * The one loop that asks again. Does `work` against the connection `nc`, again whenever the server
 * leaves it unanswered in time while the connection is open: slowness is no refusal, so the asking
 * ends only as the connection closes, which its pings bring about for a server that has gone, as
 * `within` has passed, or as the run it is for is stopped, which also ends an ask under way.
 * What is asked again is a read, or a write the board makes idempotent by its identity (a subject
 * that takes one message, a consumer made by name, a key put); a write that is conditional on the
 * stream's state is never asked again here, since its first ask may have landed (`isConditional`).
 *
 * @template T
 * @param {{ isClosed: () => boolean }} nc
 * @param {() => Promise<T>} work
 * @param {{ unanswered?: () => void, signal?: AbortSignal, clock?: import('../system-clock.mjs').Clock, within?: number }} [how]
 *   `unanswered` is called before each time it asks again; `signal` stops the run the work is for;
 *   `within` is how many milliseconds on `clock` it goes on asking, without end where not given. A
 *   write whose outcome its caller must know is given no such bound, since it may have landed
 * @returns {Promise<T>}
 * @throws what `work` throws that is not an unanswered request, and any failure once the connection
 *   is closed; `NeverAnswered` once `within` has passed; the reason of `signal` as it aborts, or,
 *   where it had aborted before the work was asked for, after one ask left unanswered
 */
export async function askedAgain(nc, work, { unanswered = () => {}, signal, clock, within = Infinity, deadline = Infinity } = {}) {
  const started = clock?.now() ?? 0;
  const until = Math.min(within === Infinity ? Infinity : started + within, deadline);
  for (;;) {
    if (deadline !== Infinity && clock.now() >= deadline) throw new NeverAnswered(Math.max(0, clock.now() - started));
    try {
      return await unlessStopped(work, signal);
    } catch (error) {
      if (!isUnansweredInTime(error) || nc.isClosed()) throw error;
      if (signal?.aborted) throw stopOfTheRun(signal.reason);
      if (until !== Infinity && clock.now() >= until) throw new NeverAnswered(within === Infinity ? Math.max(0, clock.now() - started) : within);
      unanswered();
    }
  }
}

/** What `work` gives, or the stop of the run `signal` stops, where that comes first. Work begun after the stop, such as a forwarder's letting its record go, is done. */
export async function unlessStopped(work, signal) {
  if (signal === undefined || signal.aborted) return work();
  const stopped = Promise.withResolvers();
  const leave = onceAborted(signal, (reason) => stopped.reject(stopOfTheRun(reason)));
  try {
    return await Promise.race([work(), stopped.promise]);
  } finally {
    leave();
  }
}

/**
 * @returns {boolean} whether a request's headers make its write conditional on the stream's state
 *   (`Nats-Expected-...`), so that asking again after a late answer would be refused for what the
 *   first ask did; its caller reads what the board holds to find whether it landed
 */
function isConditional(options) {
  const names = options?.headers?.keys?.() ?? [];
  return names.some((name) => /^Nats-Expected-/i.test(name));
}

/**
 * The connection `nc` as the libraries are given it: its `request` asked again as `askedAgain`
 * says, except a conditional write, and everything else the connection's own. The libraries make
 * every request of a stream, consumer or bucket through `request`, so this is the one door they
 * enter by; a call the libraries make another way is made through `askedAgain` by the client.
 *
 * @param {object} nc
 * @param {{ signal?: AbortSignal, clock?: import('../system-clock.mjs').Clock, within?: number }} [how] as `askedAgain` takes it
 */
export function reasking(nc, how) {
  const request = (subject, data, options) => (isConditional(options) ? nc.request(subject, data, options) : askedAgain(nc, () => nc.request(subject, data, options), how));
  return requestingBy(nc, request);
}

/** The connection `nc` with `request` in place of its own, and everything else the connection's own. */
export function requestingBy(nc, request) {
  return withCalls(nc, { request });
}

/** The connection `nc` with each of `calls` under its name, and everything else the connection's own. */
export function withCalls(nc, calls) {
  return new Proxy(nc, {
    get: (target, name) => {
      if (Object.hasOwn(calls, name)) return calls[name];
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
