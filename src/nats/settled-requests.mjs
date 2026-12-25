import { createInbox, NoRespondersError, RequestError, TimeoutError } from '@nats-io/nats-core';
import { JetStreamApiError } from '@nats-io/jetstream';
import { withCalls } from './asking-again.mjs';
import { UnreadableAnswer } from './failures.mjs';

/** The status the server answers a request with where nobody is there to answer it. */
const NO_RESPONDERS = 503;
/** How long a request given no time of its own waits, as the library's does. */
const UNTIMED_REQUEST_MS = 1000;
/** The header the server gives a stored message's place in its stream in, on every message it answers a direct get with. */
const STORED_AT = 'Nats-Sequence';
/** The statuses that end the messages the server answers one request with: the end of them, and that there are none. */
const NO_MORE = new Set([204, 404]);
/** The header the end of an answer says in how many messages it left out, and the status of a request for more than one answer holds. */
const LEFT_OUT = 'Nats-Num-Pending';
const TOO_MANY = 413;
/** What begins the subject a message pulled from a consumer is acknowledged on, which the server's own answers have none of. */
const ACKNOWLEDGED_ON = '$JS.ACK.';

/**
 * The connection `nc` whose every request settles, whatever its answer holds. The library's own
 * requests read an answer's headers where nothing catches what that throws, so an answer with headers
 * it refuses to read leaves the request waiting, for good or until it is asked again for good, and a
 * request for many answers with none of them. These read the headers themselves.
 *
 * - `request` is the library's in everything else: it fails with `TimeoutError` where nothing answered
 *   in time, as a `RequestError` whose cause says why where nobody is there to answer, the user may
 *   not ask, or the connection closed, and with what the library throws for one it will not send; and
 *   with `UnreadableAnswer` for a stored message whose headers cannot be read.
 * - `requestStored(subject, data, { within, clock, whole })` gives every stored message the server answers one
 *   request with, as they arrived, whatever their headers hold, once the server says there are no more.
 *   It fails as `request` does, `within` milliseconds on `clock` being the time they have to arrive,
 *   and with a `JetStreamApiError` for any other word of the server's. Where `whole` is asked, an answer the
 *   server ended before it had given everything, for its size, is one too, of the code it refuses too many messages with.
 *
 * @param {object} nc
 * @param {string} inboxPrefix the prefix of the subjects the connection's user may be answered on
 * @returns {object} the connection, its `request` this one, and everything else its own
 */
export function settlingEveryRequest(nc, inboxPrefix) {
  return withCalls(nc, {
    request: async (subject, data, { timeout = UNTIMED_REQUEST_MS, headers } = {}) =>
      judged(await answered(nc, { inboxPrefix, subject, data, headers, hearing: { max: 1, timeout }, hears: (answer, settle) => settle(answer) }), subject),
    requestStored: (subject, data, { within, clock, whole = false }) => storedAnswers(nc, { inboxPrefix, subject, data, within, clock, whole }),
  });
}

async function storedAnswers(nc, { inboxPrefix, subject, data, within, clock, whole }) {
  const answers = [];
  const hears = (answer, settle) => {
    if (isOfAStream(answer)) answers.push(answer);
    else settle(endOf(answer, subject, whole));
  };
  await answered(nc, { inboxPrefix, subject, data, hearing: {}, hears, deadline: { clock, within } });
  return answers;
}

/**
 * Publishes a request and settles as `hears(answer, settle)` settles it, or with why it got no answer:
 * `TimeoutError` where `deadline` gives one and it passes first. However it settles, it ends the
 * subscription the answers come on. What `hears` throws fails the request, since the library lets
 * nothing thrown where it hands an answer over reach the asker.
 */
async function answered(nc, { inboxPrefix, subject, data, headers, hearing, hears, deadline }) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const over = new AbortController();
  deadline?.clock.sleep(deadline.within, { signal: over.signal }).then(() => reject(new TimeoutError()), () => {});
  const inbox = createInbox(inboxPrefix);
  const heard = (error, answer) => {
    if (error) return reject(failedAs(error));
    try {
      return hears(answer, resolve);
    } catch (thrown) {
      return reject(thrown);
    }
  };
  const subscription = nc.subscribe(inbox, { ...hearing, callback: heard });
  subscription.requestSubject = subject;
  subscription.closed.then(() => reject(new RequestError('connection closed')));
  try {
    nc.publish(subject, data, { reply: inbox, headers });
  } catch (error) {
    reject(error);
  }
  try {
    return await promise;
  } finally {
    over.abort();
    subscription.unsubscribe();
  }
}

/**
 * @param {(options: { inboxPrefix?: string }) => Promise<object>} transport what makes a connection
 * @returns {(options: { inboxPrefix?: string }) => Promise<object>} what makes it with every request settled, as `settlingEveryRequest`
 *   says; a connection that does more to a request, such as one that names its user in a refusal, is made over this one
 */
export function settling(transport) {
  return async (options) => settlingEveryRequest(await transport(options), options.inboxPrefix);
}

function failedAs(error) {
  return error instanceof TimeoutError ? error : new RequestError(error.message, { cause: error });
}

/** The answer, where it is one its asker can read. */
function judged(answer, subject) {
  if (isOfAStream(answer)) refuseUnreadableHeaders(answer);
  else refuseWhereNobodyAnswers(answer, subject);
  return answer;
}

/** Whether an answer is a message a stream holds, rather than the server's own word; one whose headers cannot be read is, since the server writes its own whole. */
function isOfAStream(answer) {
  if (answer.reply?.startsWith(ACKNOWLEDGED_ON)) return true;
  try {
    return answer.headers?.has(STORED_AT) === true;
  } catch {
    return true;
  }
}

/** @returns {boolean} whether `error` says that the messages a request asked for are more than the server gives in one answer, by number or by size */
export function isMoreThanOneAnswer(error) {
  return error instanceof JetStreamApiError && error.apiError().code === TOO_MANY;
}

/** What the server's own word, given after the messages it answers with, makes of the request: nothing where it says there are no more. */
function endOf(word, subject, whole) {
  refuseWhereNobodyAnswers(word, subject);
  const { code, description } = word.headers ?? {};
  if (whole && Number(word.headers?.get(LEFT_OUT)) > 0) throw new JetStreamApiError({ code: TOO_MANY, err_code: 0, description: 'the server ended its answer before it had given every message asked for' });
  if (NO_MORE.has(code)) return undefined;
  throw new JetStreamApiError({ code: code ?? 0, err_code: 0, description: description ?? 'the server ended its answers without saying why' });
}

function refuseWhereNobodyAnswers(answer, subject) {
  if (answer.headers?.code === NO_RESPONDERS && answer.data.length === 0) throw failedAs(new NoRespondersError(subject));
}

/**
 * Refuses a message of a stream's whose headers no writer of the board's gives one, however it was
 * read: by a request, or delivered to a listing.
 *
 * @param {{ headers?: object }} message
 * @throws {UnreadableAnswer}
 */
export function refuseUnreadableHeaders(message) {
  const status = statusOf(message);
  if (status > 0) throw new UnreadableAnswer(message, `they begin with the server's status ${status}`);
}

function statusOf(message) {
  try {
    return message.headers?.code ?? 0;
  } catch (error) {
    throw new UnreadableAnswer(message, error.message);
  }
}
