import { nuid, TimeoutError } from '@nats-io/nats-core';
import { jetstream, jetstreamManager } from '@nats-io/jetstream';
import { Kvm } from '@nats-io/kv';
import { askedAgain, reasking, withCalls } from './asking-again.mjs';
import { clockWhileOpen, closingOf, whileOpenOn } from './failures.mjs';
import { bucketOptions, MARKER_TTL, STREAM } from './layout.mjs';
import { publishedAndFlushed, pullOne, stateConsumer } from './listener-consumer.mjs';
import { askingWith, patienceOf } from './letting-go.mjs';
import { firstFrom, lastMessages, lastOf, lastOn, pageFrom } from './stored-messages.mjs';
import { following, listing } from './stream-views.mjs';
import { atomicBatch, isWrittenOnce, isWrongLastSequence } from './stream-writes.mjs';

/**
 * The client over a connection `connecting` made, and the few ways the board uses it: a get by
 * subject, the first and the last on a filter, a listing by filter, a page of what follows a place, a write
 * once, one on the last message of a filter, an atomic batch, a pull of one message, a key-value
 * bucket. `whileOpen(work)` is the one way to run them: it gives what fails as a board refusal, and
 * ends with the connection (`whileOpenOn`).
 *
 * Every request the libraries make goes through the one door `reasking` makes of the connection, and so
 * does the lookup of a bucket's last messages (`lastMessages`), which the board makes itself. Each is asked
 * again for the connection lease at most, or until the run the client is for is stopped. A wait with a time
 * limit of its own asks once instead (`stateConsumer`, `pullOne`), so each of its requests ends in a stated
 * time. What waits between two requests waits on the client's `clock`, whose sleeps end with the
 * connection and as the run is stopped.
 *
 * A view holds one of a member's few names on the server, so the views of a stopped run are let go of before
 * `close()` closes the connection, for as long as the run's `patience` lasts, which every request asked counts in.
 *
 * @param {object} connection one whose every request settles (`settlingEveryRequest`)
 * @param {{ server: string, inboxPrefix: string, views?: () => string[] }} where
 * @param {{ clock: import('../system-clock.mjs').Clock, requestWait: number, leases: { connection: number }, signal?: AbortSignal }} timing
 *   the clock the client waits on; how long a request waits for its answer before it is asked again,
 *   and for how long it is; and the signal that stops the run the client is for, where it has one
 * @param {import('./letting-go.mjs').Patience} [patience] the run's, where other connections or other work of the run share it
 */
export async function clientOver(connection, { server, inboxPrefix, views = () => [`view_${nuid.next()}`] }, timing, patience = patienceOf({ ...timing, deadline: Infinity })) {
  const { clock: given, requestWait, leases, signal } = timing;
  const nc = askingWith(patience, connection);
  const closing = closingOf(nc, server);
  const whileOpen = whileOpenOn(nc, closing, server);
  const clock = clockWhileOpen(closing, given, signal);
  /** The clock a request's own time is measured on, which a stop does not end, so one asked as the run ends still ends in time. */
  const requestClock = clockWhileOpen(closing, given);
  const viewsHeld = new Set();
  /** Notes a view as held until what this returns is called. */
  const hold = () => {
    const { promise, resolve } = Promise.withResolvers();
    viewsHeld.add(promise);
    return () => { viewsHeld.delete(promise); resolve(); };
  };
  const isBounded = timing.deadline !== undefined && timing.deadline < Infinity && timing.finishingStop === undefined;
  const bounded = isBounded ? boundedConnection(nc, { clock: given, deadline: timing.deadline, requestWait }) : nc;
  const askedFor = { clock: given, within: leases.connection, signal, ...(isBounded ? { deadline: timing.deadline } : {}) };
  const asking = reasking(bounded, askedFor);
  const js = jetstream(asking, { timeout: requestWait });
  const writing = jetstream(bounded, { timeout: requestWait });
  const jsm = await jetstreamManager(asking, { checkAPI: false, timeout: requestWait });
  const askingOnce = await jetstreamManager(nc, { checkAPI: false, timeout: requestWait });
  const kvm = new Kvm(js);
  const viewing = { nc, jsm, inboxPrefix, views, clock, run: { signal, hold, jsm: askingOnce } };
  const buckets = {};
  const bucket = async (name) => (buckets[name] ??= await kvm.open(name, { allow_direct: bucketOptions()[name].allow_direct }));
  return {
    jsm,
    clock,
    whileOpen,
    get: (stream, subject) => lastOn(jsm, stream, subject),
    first: (stream, filter, seq = 1) => firstFrom(jsm, stream, filter, seq),
    last: (stream, filter) => lastOf(jsm, stream, filter),
    list: (stream, filter, options) => listing(viewing, stream, filter, options),
    follow: (stream, filter, onEntry, deadline, options) => following(viewing, stream, filter, onEntry, deadline, options),
    /**
     * Writes to a subject that takes one message; resolves to undefined where it holds one already.
     * `unanswered()` is called for each ask the server leaves unanswered in time, which may have
     * landed whatever a later ask is answered.
     */
    writeOnce: async (subject, payload, options = {}, unanswered = () => {}) => {
      try {
        return await askedAgain(bounded, () => writing.publish(subject, payload, options), { unanswered, signal, ...(isBounded ? { clock: given, deadline: timing.deadline } : {}) });
      } catch (error) {
        if (isWrittenOnce(error)) return undefined;
        throw error;
      }
    },
    /**
     * Writes to `subject` where the last message on the filter `of` is the one at `after`, or there is
     * none for 0; resolves to its place, and to undefined where the last is another, which may be this
     * write's own where an ask of it went unanswered.
     */
    writeAfter: async (subject, payload, { of, after }) => {
      try {
        return (await askedAgain(bounded, () => writing.publish(subject, payload, { expect: { lastSubjectSequence: after, lastSubjectSequenceSubject: of } }), { signal, ...(isBounded ? { clock: given, deadline: timing.deadline } : {}) })).seq;
      } catch (error) {
        if (isWrongLastSequence(error)) return undefined;
        throw error;
      }
    },
    page: (stream, filter, page) => askedAgain(bounded, () => pageFrom(bounded, stream, filter, page, { clock: requestClock, within: requestWait }), askedFor),
    lastMessages: (stream, filter) => askedAgain(bounded, () => lastMessages(bounded, stream, filter, { clock: requestClock, within: requestWait }), askedFor),
    batch: (messages) => atomicBatch(nc, messages, { readLast: (subject) => lastOn(jsm, STREAM, subject), requestWait, signal }),
    stateConsumer: (stream, config) => stateConsumer(askingOnce, stream, config),
    pullOne: (stream, consumer, wait) => pullOne(nc, stream, consumer, wait, requestWait),
    bucket,
    /** Publishes an acknowledgement and flushes it to the server, run through `whileOpen` here, since its caller holds no client. */
    acknowledge: (reply) => whileOpen(publishedAndFlushed(nc, reply, '+ACK')),
    removeKey: async (name, key) => (await bucket(name)).purge(key, { ttl: MARKER_TTL }),
    isClosed: () => nc.isClosed(),
    close: async () => {
      if (signal?.aborted) await patience.within(Promise.all(viewsHeld));
      await nc.close();
    },
  };
}

/**
 * One deadline-owning wrapper over `nc`: clamps both `request` (`options.timeout`) and
 * `requestStored` (`options.within`) dynamically by `deadline - clock.now()`, rejecting immediately
 * with `TimeoutError` once `deadline` has passed.
 */
export function boundedConnection(nc, { clock, deadline, requestWait }) {
  const remaining = () => {
    const left = deadline - clock.now();
    if (left <= 0) throw new TimeoutError();
    return left;
  };
  const request = async (subject, data, options) => nc.request(subject, data, { ...options, timeout: Math.max(1, Math.min(requestWait, remaining())) });
  const requestStored = async (subject, data, options) => nc.requestStored(subject, data, { ...options, within: Math.max(1, Math.min(options?.within ?? requestWait, remaining())) });
  return withCalls(nc, { request, requestStored });
}
