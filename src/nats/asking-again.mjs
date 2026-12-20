import { TimeoutError } from '@nats-io/nats-core';

/** @returns {boolean} whether `error` says the server left a request unanswered in time */
export function isUnansweredInTime(error) {
  return error instanceof TimeoutError || error?.cause instanceof TimeoutError;
}

/**
 * The one loop that asks again. Does `work` against the connection `nc`, again whenever the server
 * leaves it unanswered in time while the connection is open: slowness is never a refusal, so only
 * the connection closing, which its pings bring about for a server that has gone, ends the asking.
 * What is asked again is a read, or a write the board makes idempotent by its identity (a subject
 * that takes one message, a consumer made by name, a key put); a write that is conditional on the
 * stream's state is never asked again here, since its first ask may have landed (`isConditional`).
 *
 * @template T
 * @param {{ isClosed: () => boolean }} nc
 * @param {() => Promise<T>} work
 * @param {() => void} [unanswered] called before each time it asks again
 * @returns {Promise<T>}
 * @throws what `work` throws that is not an unanswered request, and any failure once the connection is closed
 */
export async function askedAgain(nc, work, unanswered = () => {}) {
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (!isUnansweredInTime(error) || nc.isClosed()) throw error;
      unanswered();
    }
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
 */
export function reasking(nc) {
  const request = (subject, data, options) => (isConditional(options) ? nc.request(subject, data, options) : askedAgain(nc, () => nc.request(subject, data, options)));
  return requestingBy(nc, request);
}

/** The connection `nc` with `request` in place of its own, and everything else the connection's own. */
export function requestingBy(nc, request) {
  return new Proxy(nc, {
    get: (target, name) => {
      if (name === 'request') return request;
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
