import { JetStreamApiError, JetStreamError } from '@nats-io/jetstream';
import { ClosedConnectionError, ConnectionError, InvalidArgumentError, InvalidOperationError, InvalidSubjectError, PermissionViolationError, RequestError, TimeoutError } from '@nats-io/nats-core';
import { BoardRefusal } from '../refusal.mjs';

/**
 * What a failure met while reaching the NATS board is, decided here once for every operation: each
 * connection is made through `connecting`, and work on it is run through `whileOpenOn`.
 *
 * A failure is the connection's by where it arose, never by what it says: every connection the board
 * has is made through `connecting`, which notes each error that making it, or a call on it, raises.
 * So an error of a kind nobody listed is the connection's all the same, and one the board's own code
 * raises never is, whatever its words.
 */

/**
 * The texts the server ends a connection with where it judged the credential and refused it. The
 * server's text is all that says so: the client library gives the first two and `Authentication
 * Timeout`, where the server judged nothing, one class, and the last no class of its own. A text not
 * here is no judgement of the credential.
 */
const CREDENTIAL_JUDGED = new Set(['authorization violation', 'account authentication expired', 'user authentication expired', 'user authentication revoked']);

/** The client library's text for a server that offers no TLS where the board requires it. */
const NO_TLS_OFFERED = "server does not support 'tls'";

/** The kinds of error JavaScript and the client library raise for a call made wrongly, a fault of the caller's and not of the connection. */
const MADE_WRONGLY = [TypeError, RangeError, ReferenceError, InvalidArgumentError, InvalidOperationError, InvalidSubjectError];

/** The client library's text for a request whose connection closed under it, which says nothing of why. */
const CLOSED_UNDER_A_REQUEST = 'connection closed';

/** The errors a connection raised. */
const RAISED = new WeakSet();

/** The refusals that are the server's answer to a request. */
const ANSWERS = new WeakSet();

/** @returns {unknown} `error`, noted as the connection's, unless it says the call was made wrongly */
function raisedByACall(error) {
  return MADE_WRONGLY.some((kind) => error instanceof kind) ? error : raisedByTheConnection(error);
}

/** @returns {Error} `error`, noted as the connection's */
function raisedByTheConnection(error) {
  const raised = error instanceof Error ? error : new ConnectionError(String(error), { cause: error });
  RAISED.add(raised);
  return raised;
}

/**
 * Makes a connection to the server, the one way the board makes any.
 *
 * @param {string} server
 * @param {() => Promise<object>} connect makes the library's connection
 * @returns {Promise<object>} the connection, each of its calls noting what it raises as the connection's
 * @throws {BoardRefusal} as `asRefusal` says; a refusal `connect` throws of its own, such as its
 *   authenticator's, as it is
 * @throws an error saying the connect was called wrongly, as it is
 */
export async function connecting(server, connect) {
  try {
    return notingWhatItRaises(await connect());
  } catch (error) {
    throw asRefusal(raisedByACall(error), server);
  }
}

/** The connection `nc`, its properties and calls its own, with what a call raises, at once, later or among its replies, noted as the connection's. */
function notingWhatItRaises(nc) {
  return withCallsReplaced(nc, (call) => {
    let result;
    try {
      result = call();
    } catch (error) {
      throw raisedByACall(error);
    }
    if (typeof result?.then !== 'function') return result;
    return result.then(notingWhileIterated, (error) => {
      throw raisedByACall(error);
    });
  });
}

/** The replies to a request for many, which fail as they are iterated, with what that raises noted; any other result as it is. */
function notingWhileIterated(result) {
  if (typeof result?.[Symbol.asyncIterator] !== 'function') return result;
  return withCallsReplaced(result, (call, name) => (name === Symbol.asyncIterator ? iterated(call()) : call()));
}

async function* iterated(replies) {
  try {
    yield* { [Symbol.asyncIterator]: () => replies };
  } catch (error) {
    throw raisedByACall(error);
  }
}

function withCallsReplaced(object, replace) {
  return new Proxy(object, {
    get: (target, name) => {
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? (...args) => replace(() => value.apply(target, args), name) : value;
    },
  });
}

/**
 * The closing of the connection `nc`, as the one signal everything waiting on it is registered on.
 * A signal and not a promise, since a connection stays open for as long as its process runs: what
 * waits on a signal is taken off it once it has settled, where a promise keeps every reaction it is
 * given, and all it holds, until the promise itself settles.
 *
 * @param {object} nc a connection `connecting` made
 * @param {string} server
 * @returns {AbortSignal} which aborts once the connection has closed, its reason the refusal that closing is
 */
export function closingOf(nc, server) {
  const closing = new AbortController();
  nc.closed().then((error) => closing.abort(asRefusal(raisedByTheConnection(error ?? new ClosedConnectionError()), server)));
  return closing.signal;
}

/**
 * What runs work on the connection `nc` for as long as it is open: the work settles as the refusal
 * the connection's closing is once it closes, whatever the work was waiting on, so no wait outlives
 * its connection. Why a connection closed is known only once it has: the client library fails the
 * requests under way first, saying no more than that it closed, or that they were not answered. So
 * work that fails as its connection closes is refused for the closing, which the library always
 * completes, within a bound of its own. Work that has settled leaves nothing registered on `closing`.
 *
 * @param {object} nc a connection `connecting` made
 * @param {AbortSignal} closing its closing, as `closingOf` gives it
 * @param {string} server
 * @returns {<T>(work: Promise<T>) => Promise<T>} which rejects as `asRefusal` says
 */
export function whileOpenOn(nc, closing, server) {
  return async (work) => {
    const closed = Promise.withResolvers();
    const leave = onceAborted(closing, closed.reject);
    try {
      return await Promise.race([work, closed.promise]);
    } catch (error) {
      if (saysOnlyThatItClosed(error) || (nc.isClosed() && isUnanswered(error))) await closed.promise;
      throw asRefusal(error, server);
    } finally {
      leave();
    }
  };
}

/**
 * The clock the work on a connection waits on: `clock`, whose sleeps end as the connection closes, so
 * work that waits between two requests leaves no timer that keeps its process running. A sleep that
 * is over leaves nothing registered on `closing`, nor on the signal it was given; `AbortSignal.any`
 * would leave both holding what it made of them.
 *
 * @param {AbortSignal} closing the connection's closing, as `closingOf` gives it
 * @param {import('../system-clock.mjs').Clock} clock
 * @returns {import('../system-clock.mjs').Clock} whose `sleep` rejects once the connection has closed
 */
export function clockWhileOpen(closing, clock) {
  return {
    now: clock.now,
    sleep: async (ms, { signal } = {}) => {
      const ending = new AbortController();
      const leaveClosing = onceAborted(closing, () => ending.abort(new ClosedConnectionError()));
      const leaveSignal = onceAborted(signal, (reason) => ending.abort(reason));
      try {
        await clock.sleep(ms, { signal: ending.signal });
      } finally {
        leaveClosing();
        leaveSignal();
      }
    },
  };
}

/**
 * Calls `react` with the signal's reason once `signal` aborts, at once where it has; never where there is no signal.
 *
 * @returns {() => void} takes `react` off the signal
 */
function onceAborted(signal, react) {
  const aborted = () => react(signal.reason);
  if (signal?.aborted) aborted();
  else signal?.addEventListener('abort', aborted, { once: true });
  return () => signal?.removeEventListener('abort', aborted);
}

function saysOnlyThatItClosed(error) {
  return withItsCauses(error).some((one) => one instanceof ClosedConnectionError || (one instanceof RequestError && one.message === CLOSED_UNDER_A_REQUEST));
}

function isUnanswered(error) {
  return withItsCauses(error).some((one) => one instanceof TimeoutError);
}

/** @returns {boolean} whether `refusal` is the server's answer to a request, which it then did not carry out, rather than a connection that failed under it */
export function isAnswered(refusal) {
  return ANSWERS.has(refusal);
}

function answered(refusal) {
  ANSWERS.add(refusal);
  return refusal;
}

/**
 * Whether a failure of work on the board is one the server or the connection to it raised, or a
 * refusal made of one, rather than a fault met in the board's own code, which `whileOpenOn` gives
 * back as it is.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isOfTheBoard(error) {
  if (error instanceof BoardRefusal) return true;
  return withItsCauses(error).some((one) => one instanceof PermissionViolationError || one instanceof JetStreamApiError || one instanceof JetStreamError || RAISED.has(one));
}

/**
 * The refusal a failure of work on the board is:
 *
 * - `not-granted` where the server refused one request for the credential's permissions. Every request
 *   the board makes as a member is one `permissionsFor` admits, so a member's credential the server
 *   refuses one of was issued under other grants or by a board that asked less of it, and is issued
 *   again, which the refusal says in the board's own words rather than the server's.
 * - `board-failed`, in the server's words, where the server answered a request with any other refusal.
 * - `not-granted` where the server judged the credential itself and refused it, as the board connects
 *   or on a connection already open, where a write may be under way.
 * - `no-board` for anything else the connection raised.
 *
 * The first two are the server's answers to a request (`isAnswered`). Any other error is given back as
 * it is, and never taken for a board out of reach: a fault in the board's own code, a call made
 * wrongly, or what the client libraries refuse before they ask the server, such as a server too old
 * for what they are asked.
 *
 * @param {unknown} error
 * @param {string} server
 * @returns {unknown} a `BoardRefusal`, or `error` itself
 */
function asRefusal(error, server) {
  if (error instanceof BoardRefusal || !isOfTheBoard(error)) return error;
  const causes = withItsCauses(error);
  if (requestNotPermitted(error) !== undefined) return answered(new BoardRefusal('not-granted', "the board's server refused a request its credential does not permit; a member's credential holds the permissions of the grants and the board it was issued under, so the installation issues it again with `board issue`"));
  if (causes.some((one) => one instanceof JetStreamApiError || one instanceof JetStreamError)) return answered(new BoardRefusal('board-failed', error.message));
  if (causes.some((one) => CREDENTIAL_JUDGED.has(one.message.toLowerCase()))) return new BoardRefusal('not-granted', `the board's server refused the credential: ${error.message}`);
  const reached = causes.some((one) => one.message === NO_TLS_OFFERED) ? 'reached encrypted' : 'reached';
  return new BoardRefusal('no-board', `the NATS board at ${server} cannot be ${reached}: ${error.message}`);
}

/**
 * The server's refusal of a request its connection's user may not make.
 *
 * @param {unknown} error a failure of work on a connection
 * @returns {PermissionViolationError | undefined} undefined for any other failure
 */
export function requestNotPermitted(error) {
  return withItsCauses(error).find((one) => one instanceof PermissionViolationError);
}

/** @returns {Error[]} the error, the one that caused it, the one that caused that, and so on */
function withItsCauses(error) {
  const causes = [];
  for (let one = error; one instanceof Error && !causes.includes(one); one = one.cause) causes.push(one);
  return causes;
}
