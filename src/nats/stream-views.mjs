import { createInbox, nanos } from '@nats-io/nats-core';
import { dateAt } from '../time-forms.mjs';
import { stopOfTheRun } from './failures.mjs';
import { MAX_PAYLOAD_BYTES } from './layout.mjs';
import { headerOf, storedMessage } from './stored-messages.mjs';

/** How long a consumer made for one listing is kept once no one listens on it, before the server removes it. */
const LAPSE_MS = 5000;
/** JetStream's error code for a consumer made under a name another consumer of a different configuration holds. */
const CONSUMER_EXISTS = 10148;
/** How long a view waits before asking again whether it has caught up. */
const CATCH_UP_POLL_MS = 10;
/** How long a view waits before trying its names again while every one is held. */
const VIEW_RETRY_MS = 50;
/** The header a message delivered without its text says its text's size in. */
const SIZE = 'Nats-Msg-Size';

/**
 * A consumer delivering to an inbox of the connection's own, so its permissions need name only the
 * filter it may read (`filteredBy`): from the start, or each subject's last, and on from there. Its name
 * is one of the member's few (`views`), held from when it is made until `stop()` resolves, so it is held no
 * longer than the operation that made it; one whose maker went away without stopping it lapses on
 * the server after `LAPSE_MS`.
 *
 * `run` is the run the view is for, where it can be stopped. Its stop ends the operation at once, wherever that
 * waits, and the view is let go behind it by requests the stop does not end (`run.jsm`), noted by `run.hold()`
 * until it is. The stop may have cut off the making of the view, which the server may have done or not: it is then
 * asked for again, as one made by name is made once, and removed where the name is this view's.
 *
 * @returns {Promise<{ caughtUp: () => Promise<void>, stop: () => Promise<void> } | undefined>}
 *   undefined where every name stays held until `deadline`, never where it is `Infinity`
 */
async function delivering({ nc, jsm, inboxPrefix, views, clock, run = NOT_STOPPED }, stream, filter, { deliverPolicy, startSeq, headersOnly = false, onMessage, deadline }) {
  refuseOnceStopped(run);
  const inbox = createInbox(inboxPrefix);
  let received = 0;
  const subscription = nc.subscribe(inbox, {
    callback: (error, message) => {
      if (error) return;
      received += 1;
      onMessage(message);
    },
  });
  const config = { ...filteredBy(filter), deliver_subject: inbox, ack_policy: 'none', deliver_policy: deliverPolicy, ...(startSeq === undefined ? {} : { opt_start_seq: startSeq }), ...(headersOnly ? { headers_only: true } : {}), inactive_threshold: nanos(LAPSE_MS), mem_storage: true, num_replicas: 1 };
  const letGo = run.hold();
  const removed = (by, name) => by.consumers.delete(stream, name).catch(() => {});
  const made = async (by, free) => by.consumers.add(stream, { ...config, name: free });
  let unanswered;
  let name;
  try {
    name = await createdOnAFreeName(views(), async (free) => {
      unanswered = free;
      try {
        await made(jsm, free);
      } catch (error) {
        if (isHeld(error)) unanswered = undefined;
        throw error;
      }
    }, { clock, deadline });
  } finally {
    if (name === undefined) {
      subscription.unsubscribe();
      if (run.signal?.aborted && unanswered !== undefined) made(run.jsm, unanswered).then(() => removed(run.jsm, unanswered)).catch(() => {}).finally(letGo);
      else letGo();
    }
  }
  if (name === undefined) return undefined;
  return {
    caughtUp: (enough) => caughtUp(jsm, stream, name, () => received, { clock, enough }),
    stop: async () => {
      subscription.unsubscribe();
      if (!run.signal?.aborted) await removed(jsm, name);
      if (run.signal?.aborted) removed(run.jsm, name).finally(letGo);
      else letGo();
      refuseOnceStopped(run);
    },
  };
}

/** @throws the stop's reason where the run is stopped, so an operation of several views begins none after its stop */
function refuseOnceStopped({ signal }) {
  if (signal?.aborted) throw stopOfTheRun(signal.reason);
}

/** The run of a view nobody stops. */
const NOT_STOPPED = Object.freeze({ signal: undefined, hold: () => () => {} });

/**
 * What a consumer is on: one filter, or the messages of any of several, no two of which match the same
 * subject. A consumer of several is made on a subject that names neither it nor its filters, which a
 * forwarder's permissions admit and a member's do not.
 */
function filteredBy(filter) {
  return Array.isArray(filter) ? { filter_subjects: filter } : { filter_subject: filter };
}

/**
 * Makes a consumer, by `make(name)`, under the first of `names`, from a random one on, that no other
 * consumer holds. While every one is held, by views of the member's other operations or by ones whose maker
 * went away before stopping them, it tries again, on the clock, until `deadline`, trying each name at
 * least once. A name held by a view whose maker is gone is free again once the server lapses it.
 *
 * @returns {Promise<string | undefined>} the name, or undefined at the deadline
 */
async function createdOnAFreeName(names, make, { clock, deadline }) {
  for (;;) {
    const start = Math.floor(Math.random() * names.length);
    for (let offset = 0; offset < names.length; offset += 1) {
      const name = names[(start + offset) % names.length];
      try {
        await make(name);
        return name;
      } catch (error) {
        if (!isHeld(error)) throw error;
      }
    }
    if (clock.now() >= deadline) return undefined;
    await clock.sleep(Math.min(VIEW_RETRY_MS, Math.max(0, deadline - clock.now())));
  }
}

/**
 * Resolves once a view has been handed everything its filter holds: the server has nothing pending
 * for its consumer, and every message the consumer delivered has arrived. Both are the server's
 * answers at the moment they are asked, so a message that lapses before it is delivered is simply
 * no longer pending.
 */
export async function caughtUp(jsm, stream, name, received, { clock, enough = () => false }) {
  for (;;) {
    if (enough()) return;
    const info = await jsm.consumers.info(stream, name);
    if (info.num_pending === 0 && received() >= info.delivered.consumer_seq) return;
    await clock.sleep(CATCH_UP_POLL_MS);
  }
}

/** @returns {boolean} whether `error` is the server's refusal to make a consumer under a name another of a different configuration holds */
function isHeld(error) {
  const code = error?.api_error?.err_code ?? error?.code;
  return code === CONSUMER_EXISTS;
}

/**
 * Every message on `filter` in `stream`, or on any of several (`filteredBy`), oldest first; with
 * `lastPerSubject`, only each subject's last, as a bucket's current entries; with `after`, only those after
 * that sequence, and with `most`, the oldest `most` of them; with `headersOnly`, each without its text and
 * with its `size`. It waits for a view as long as every one of the member's is held, since a view is held no
 * longer than the operation that made it, or until the server lapses the one a gone maker left.
 *
 * @param {object} connection
 * @param {string} stream
 * @param {string | string[]} filter
 * @param {{ lastPerSubject?: boolean, after?: number, most?: number, headersOnly?: boolean }} [options]
 * @returns {Promise<Readonly<import('./stored-messages.mjs').StoredMessage>[]>}
 */
export async function listing(connection, stream, filter, { lastPerSubject = false, after, most = Infinity, headersOnly = false } = {}) {
  const messages = [];
  const view = await delivering(connection, stream, filter, {
    ...deliveryFrom({ lastPerSubject, after }),
    headersOnly,
    onMessage: (message) => messages.push(stored(message, { headersOnly })),
    deadline: Infinity,
  });
  try {
    await view.caughtUp(() => messages.length >= most);
  } finally {
    await view.stop();
  }
  return messages.sort((a, b) => a.seq - b.seq).slice(0, most);
}

function deliveryFrom({ lastPerSubject, after }) {
  if (lastPerSubject) return { deliverPolicy: 'last_per_subject' };
  return after === undefined ? { deliverPolicy: 'all' } : { deliverPolicy: 'by_start_sequence', startSeq: after + 1 };
}

/**
 * Follows `filter` in `stream` until it is stopped, through one consumer: each subject's last
 * message first, then each one written after, each handed to `onEntry` as it arrives, with
 * `headersOnly` as `listing` gives it. The caller stops it when the operation that needs it ends.
 *
 * @returns {Promise<{ caughtUp: () => Promise<void>, stop: () => Promise<void> } | undefined>}
 *   `caughtUp` resolves once `onEntry` has been handed everything the filter held; undefined where
 *   no view could be made by `deadline`
 */
export async function following(connection, stream, filter, onEntry, deadline, { headersOnly = false } = {}) {
  return delivering(connection, stream, filter, { deliverPolicy: 'last_per_subject', headersOnly, onMessage: (message) => onEntry(stored(message, { headersOnly })), deadline });
}

/**
 * A delivered message with its place in its stream, read from its acknowledgement subject:
 * `$JS.ACK.<stream>.<consumer>.<delivered>.<stream seq>.<consumer seq>.<time>.<pending>`, with a
 * domain and an account hash after `$JS.ACK.` in the longer form. One delivered without its text also has
 * its `size`.
 */
function stored(message, { headersOnly }) {
  const tokens = message.reply.split('.');
  const at = tokens.length === 9 ? 5 : 7;
  const place = { seq: Number(tokens[at]), time: dateAt(Number(BigInt(tokens[at + 2]) / 1_000_000n)) };
  return storedMessage(message, headersOnly ? { ...place, size: sizeSaid(message) } : place);
}

/**
 * The size of the text a message was delivered without, as its header says it, and the most a message holds
 * where that is not there or cannot be read.
 */
function sizeSaid(message) {
  const said = headerOf(storedMessage(message), SIZE);
  return /^\d+$/.test(said ?? '') ? Number(said) : MAX_PAYLOAD_BYTES;
}

/**
 * @returns {boolean} whether a key-value bucket's message, as a listing gives it, holds a value rather
 *   than marking its key deleted or purged; one whose headers cannot be read is no such mark, which
 *   the server and the client library write
 */
export function isLive(message) {
  const operation = headerOf(message, 'KV-Operation');
  return operation === undefined || operation === '' || operation === 'PUT';
}
