import { createInbox, credsAuthenticator, headers, nanos, NoRespondersError, nuid, TimeoutError, wsconnect } from '@nats-io/nats-core';
import { JetStreamApiError, jetstream, jetstreamManager } from '@nats-io/jetstream';
import { Kvm } from '@nats-io/kv';
import { connect } from '@nats-io/transport-node';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { clockWhileOpen, closingOf, connecting, whileOpenOn } from './failures.mjs';
import { claimsOf } from './jwt-claims.mjs';
import { askKeeper } from './keeper.mjs';
import { BUCKETS, bucketOptions, MARKER_TTL, STREAM } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';
import { dateAt } from '../time-forms.mjs';

/** How many of the connection's pings may go unanswered before the connection is taken as gone. */
const PINGS_OUTSTANDING = 2;
/** How many pings a connection sends in the length of its lease, so a lapse is noticed within it. */
const PINGS_PER_LEASE = 3;
/** How long a consumer made for one listing is kept once no one listens on it, before the server removes it. */
const LAPSE_MS = 5000;
/** JetStream's error code for a consumer made under a name another consumer of a different configuration holds. */
const CONSUMER_EXISTS = 10148;
/** How long a view waits before asking again whether it has caught up. */
const CATCH_UP_POLL_MS = 10;
/** How long a view waits before trying its names again while every one is held. */
const VIEW_RETRY_MS = 50;
/** JetStream's error code for a message a stream refuses to store, for any of its limits. */
const STORE_REFUSED = 10077;
/** JetStream's error code for an expectation of a subject's last message that does not hold. */
const WRONG_LAST_SEQUENCE = 10071;

/**
 * One connection to the NATS board as the member whose keeper `keeper` names.
 *
 * @param {{ server: string, ca?: string }} config
 * @param {string | undefined} keeper the keeper's socket, from `BOARD_KEEPER`
 * @param {import('../timing.mjs').Timing} timing the clock the client waits on, the connection lease,
 *   and how long a request waits for its answer before it is asked again
 * @returns {Promise<object>} the client, as `openClient` makes it, with `member` and `permissions`
 *   its credential names
 * @throws {BoardRefusal} `no-credential` with no keeper; `no-board` where the server cannot be reached
 */
export async function connectBoard(config, keeper, timing) {
  if (keeper === undefined || keeper === '') throw new BoardRefusal('no-credential', 'the NATS board takes a member\'s credential from its keeper; start one with `board keep` and name its socket in BOARD_KEEPER');
  const claims = claimsOf((await askKeeper(keeper)).jwt);
  const member = MemberId.parse(claims.name);
  const authenticator = async (nonce) => askKeeper(keeper, { nonce });
  const client = await openClient(config, { authenticator, inboxPrefix: SUBJECTS.inboxPrefix(member), views: () => SUBJECTS.views(member) }, timing, transportFor(config.server));
  return Object.freeze({ ...client, member, permissions: { pub: claims.nats.pub ?? { allow: [] } } });
}

/**
 * One connection to the NATS board as the installation's own user whose credential is given, such
 * as its forwarder.
 *
 * @param {{ server: string, ca?: string }} config
 * @param {string} credential a credentials file's text
 * @param {import('../timing.mjs').Timing} timing the clock the client waits on, the connection lease,
 *   and how long a request waits for its answer before it is asked again
 * @param {(options: object) => Promise<object>} [transport] what makes the connection, the library's own unless a case gives one
 * @returns {Promise<object>} the client, as `openClient` makes it
 * @throws {BoardRefusal} `no-board` where the server cannot be reached; `not-granted` where it refuses the credential;
 *   `bad-credential` for text that is not a credentials file's
 */
export async function connectWith(config, credential, timing, transport = transportFor(config.server)) {
  return openClient(config, { authenticator: authenticatorOf(credential), inboxPrefix: '_INBOX' }, timing, transport);
}

/**
 * What answers a server's nonce with a credential, as a connect takes it.
 *
 * @param {string} credential a credentials file's text
 * @returns {(nonce?: string) => object} which throws `bad-credential` where the text is not a credentials file's
 */
export function authenticatorOf(credential) {
  const answer = credsAuthenticator(new TextEncoder().encode(credential));
  return (nonce) => {
    try {
      return answer(nonce);
    } catch (error) {
      throw new BoardRefusal('bad-credential', `not a credential a server can be reached with: ${error.message}`);
    }
  };
}

/**
 * A connection to the board kept for a process's operations, made again whenever the one before
 * has closed, so a server restarted, or a network that dropped, costs the operations in between and
 * not the process. Every caller shares the connection made or being made: work begun together while none is
 * open waits for the one connection made for it, rather than each making its own, so `close()`
 * reaches every connection this made. Once `close()` is called, no connection is made again.
 *
 * - `open()` resolves to the open connection, making it where there is none; it rejects as `connect`
 *   does where it cannot be made, and the next `open()` tries again; after `close()`, it rejects
 *   `no-board`.
 * - `whileOpen(work)` runs `work` on the connection, and rejects as `open()` does where the connection
 *   cannot be made, and as the connection's own `whileOpen` does where the work fails or the
 *   connection closes first.
 * - `close()` closes the connection, waiting for one still being made.
 *
 * @param {() => Promise<{ isClosed: () => boolean, close: () => Promise<void>, whileOpen: (work: Promise<unknown>) => Promise<unknown> }>} connect
 *   refuses `no-board` where the server cannot be reached
 * @param {string} where the board, as a refusal names it
 */
export function reconnecting(connect, where) {
  let made;
  let current;
  let closed = false;
  const open = () => {
    if (closed) return Promise.reject(new BoardRefusal('no-board', `the connection to ${where} was closed by its process`));
    if (current?.isClosed()) [made, current] = [undefined, undefined];
    made ??= connect().then(
      (client) => (current = client),
      (error) => {
        made = undefined;
        throw error;
      },
    );
    return made;
  };
  return {
    open,
    whileOpen: async (work) => {
      const client = await open();
      return client.whileOpen(work(client));
    },
    close: async () => {
      closed = true;
      const client = await made?.catch(() => undefined);
      await client?.close();
    },
  };
}

/**
 * A connection and the few ways the board uses it: a get by subject, a listing by filter, a write
 * once, an atomic batch, a pull of one message, a key-value bucket. `whileOpen(work)` is the one way
 * to run them: it gives what fails as a board refusal, and ends with the connection (`whileOpenOn`).
 */
async function openClient({ server, ca }, { authenticator, inboxPrefix, views }, timing, transport) {
  const nc = await connecting(server, () => transport({ servers: server, authenticator, inboxPrefix, ...connectionLimits(timing.leases.connection), reconnect: false, ...tlsFor(server, ca) }));
  return clientOver(nc, { server, inboxPrefix, views }, timing);
}

/**
 * The client over a connection `connecting` made. Every request the libraries make goes through the
 * one door `reasking` makes of the connection, and so does the lookup of a bucket's last messages
 * (`lastMessages`), which the libraries make another way. A wait with a time limit of its own asks
 * once instead (`stateConsumer`, `pullOne`), so each of its requests ends in a stated time. What
 * waits between two requests waits on the client's `clock`, whose sleeps end with the connection.
 *
 * @param {object} nc
 * @param {{ server: string, inboxPrefix: string, views?: () => string[] }} where
 * @param {{ clock: import('../system-clock.mjs').Clock, requestWait: number }} timing the clock the
 *   client waits on, and how long a request waits for its answer before it is asked again
 */
export async function clientOver(nc, { server, inboxPrefix, views = () => [`view_${nuid.next()}`] }, { clock: given, requestWait }) {
  const closing = closingOf(nc, server);
  const whileOpen = whileOpenOn(nc, closing, server);
  const clock = clockWhileOpen(closing, given);
  const asking = reasking(nc);
  const js = jetstream(asking, { timeout: requestWait });
  const writing = jetstream(nc, { timeout: requestWait });
  const jsm = await jetstreamManager(asking, { checkAPI: false, timeout: requestWait });
  const askingOnce = await jetstreamManager(nc, { checkAPI: false, timeout: requestWait });
  const kvm = new Kvm(js);
  const buckets = {};
  const bucket = async (name) => (buckets[name] ??= await kvm.open(name, { allow_direct: bucketOptions()[name].allow_direct }));
  return {
    jsm,
    clock,
    whileOpen,
    get: (stream, subject) => jsm.direct.getMessage(stream, { last_by_subj: subject }),
    first: (stream, filter, seq = 1) => jsm.direct.getMessage(stream, { next_by_subj: filter, seq }),
    list: (stream, filter, options) => listing({ nc, jsm, inboxPrefix, views, clock }, stream, filter, options),
    follow: (stream, filter, onEntry, deadline) => following({ nc, jsm, inboxPrefix, views, clock }, stream, filter, onEntry, deadline),
    /**
     * Writes to a subject that takes one message; resolves to undefined where it holds one already.
     * `unanswered()` is called for each ask the server leaves unanswered in time, which may have
     * landed whatever a later ask is answered.
     */
    writeOnce: async (subject, payload, options = {}, unanswered = undefined) => {
      try {
        return await askedAgain(nc, () => writing.publish(subject, payload, options), unanswered);
      } catch (error) {
        if (isWrittenOnce(error)) return undefined;
        throw error;
      }
    },
    lastMessages: (stream, filter) => askedAgain(nc, () => lastMessages(jsm, stream, filter)),
    batch: (messages) => atomicBatch(nc, messages, (subject) => jsm.direct.getMessage(STREAM, { last_by_subj: subject }), requestWait),
    stateConsumer: (stream, config) => stateConsumer(askingOnce, stream, config),
    pullOne: (stream, consumer, wait) => pullOne(nc, stream, consumer, wait, requestWait),
    bucket,
    /** Publishes an acknowledgement and flushes it to the server, run through `whileOpen` here, since its caller holds no client. */
    acknowledge: (reply) => whileOpen(publishedAndFlushed(nc, reply, '+ACK')),
    removeKey: async (name, key) => (await bucket(name)).purge(key, { ttl: MARKER_TTL }),
    isClosed: () => nc.isClosed(),
    close: () => nc.close(),
  };
}

/**
 * What a connection's lease asks of its client: the connect takes the lease, and a server that
 * answers none of the pings sent over the lease is taken as gone.
 *
 * @param {number} lease the connection lease, in milliseconds
 */
export function connectionLimits(lease) {
  return { timeout: lease, pingInterval: Math.ceil(lease / PINGS_PER_LEASE), maxPingOut: PINGS_OUTSTANDING };
}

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
export function isConditional(options) {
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

/** The last message on each subject `filter` matches in `stream`, which the library asks of many replies. */
async function lastMessages(jsm, stream, filter) {
  const found = [];
  for await (const message of await jsm.direct.getLastMessagesFor(stream, { multi_last: [filter] })) found.push(message);
  return found;
}

/**
 * The TLS options for `server`: a `tls://` server is reached with TLS required, so a server, or one
 * in its place, that offers none is refused rather than spoken to in the clear; with `ca`, its
 * certificate is checked against that authority. Other schemes carry their own: `wss://` is TLS by
 * its URL, and `nats://` and `ws://` are taken only on this machine (`config.mjs`).
 */
function tlsFor(server, ca) {
  if (!server.startsWith('tls://')) return {};
  return { tls: ca === undefined ? {} : { caFile: ca } };
}

/** @returns {(options: object) => Promise<object>} what makes a connection to `server`, over the protocol its URL names */
export function transportFor(server) {
  return /^wss?:\/\//.test(server) ? wsconnect : connect;
}

/**
 * Writes messages to the stream all together or not at all: every message but the last carries the
 * batch's id and its place, and the last commits it.
 *
 * @param {object} nc
 * @param {{ subject: string, payload: string }[]} messages
 * @param {(subject: string) => Promise<{ string: () => string } | null>} readLast the message last stored at a subject
 * @param {number} requestWait how long the commit waits for its answer before the board is read
 * @throws {JetStreamApiError} where the stream refuses the batch
 */
export async function atomicBatch(nc, messages, readLast, requestWait) {
  const last = messages.at(-1);
  for (;;) {
    try {
      return await batched(nc, messages, requestWait);
    } catch (error) {
      if (!isUnansweredInTime(error) || nc.isClosed()) throw error;
    }
    const held = await readLast(last.subject);
    if (held !== null && held.string() === last.payload) return;
  }
}

/**
 * One try at `atomicBatch`, under an id of its own. The commit's answer may be lost with the batch
 * committed, so `atomicBatch` reads the last message before sending the batch again; a batch sent
 * again whole after one that landed is refused for its records written once.
 */
async function batched(nc, messages, requestWait) {
  const id = nuid.next();
  const headed = (index) => {
    const h = headers();
    h.set('Nats-Batch-Id', id);
    h.set('Nats-Batch-Sequence', String(index + 1));
    if (index === messages.length - 1) h.set('Nats-Batch-Commit', '1');
    return h;
  };
  messages.slice(0, -1).forEach(({ subject, payload }, index) => nc.publish(subject, payload, { headers: headed(index) }));
  const last = messages.at(-1);
  const answer = (await nc.request(last.subject, last.payload, { headers: headed(messages.length - 1), timeout: requestWait })).json();
  if (answer.error !== undefined) throw new JetStreamApiError(answer.error);
}

async function publishedAndFlushed(nc, subject, payload) {
  nc.publish(subject, payload);
  await nc.flush();
}

/**
 * Asks once for a consumer to be made, or to be given `config` where it is there already. Its caller
 * states it again where the server left it unanswered, since only the caller knows how long it may wait.
 *
 * @returns {Promise<boolean>} whether the server answered within the time a request waits; where it
 *   did not, the consumer may or may not be as stated
 */
async function stateConsumer(askingOnce, stream, config) {
  try {
    await askingOnce.consumers.addOrUpdate(stream, config);
    return true;
  } catch (error) {
    if (isUnansweredInTime(error)) return false;
    throw error;
  }
}

/**
 * Asks a pull consumer for its next message once, waiting at most `wait` milliseconds. Its caller
 * asks again, since only the caller knows how long it may wait.
 *
 * The request is not multiplexed: a pulled message arrives on its own subject rather than the
 * request's reply subject, which a multiplexed request matches its answers by, so it would wait for
 * a message it had already been sent.
 *
 * @returns {Promise<object | undefined>} the message, its `reply` the subject that acknowledges it;
 *   `undefined` where the pull ends with none: the server says so, with whatever status; it leaves
 *   the pull unanswered `requestWait` past its wait; or no consumer is there to answer it
 */
async function pullOne(nc, stream, consumer, wait, requestWait) {
  const expires = Math.max(Math.ceil(wait), 1);
  try {
    const answer = await nc.request(`$JS.API.CONSUMER.MSG.NEXT.${stream}.${consumer}`, JSON.stringify({ batch: 1, expires: nanos(expires) }), { timeout: expires + requestWait, noMux: true });
    return answer.headers?.code > 0 ? undefined : answer;
  } catch (error) {
    if (isUnansweredInTime(error) || error?.cause instanceof NoRespondersError) return undefined;
    throw error;
  }
}

/** @returns {boolean} whether a key-value bucket's message, as a listing gives it, holds a value rather than marking its key deleted or purged */
export function isLive(message) {
  const operation = message.headers?.get('KV-Operation');
  return operation === undefined || operation === '' || operation === 'PUT';
}

/**
 * Whether `error` is a stream's refusal of a second message on a subject that takes one. JetStream
 * gives every refusal to store a message one code, a full stream's as well, and tells them apart only
 * by the description, so a refusal for any other limit is not this one.
 *
 * @returns {boolean}
 */
export function isWrittenOnce(error) {
  const code = error?.api_error?.err_code ?? error?.code;
  const description = error?.api_error?.description ?? error?.message ?? '';
  return code === STORE_REFUSED && /per subject/i.test(description);
}

/** @returns {boolean} whether `error` is a stream's refusal of a write whose expectation of a key's last revision did not hold */
export function isWrongLastSequence(error) {
  const code = error?.api_error?.err_code ?? error?.code;
  return code === WRONG_LAST_SEQUENCE;
}

/**
 * A consumer delivering to an inbox of the connection's own, so its permissions need name only the
 * filter it may read: from the start, or each subject's last, and on from there. Its name is one of
 * the member's few (`views`), held from when it is made until `stop()` resolves, so it is held no
 * longer than the operation that made it; one whose maker went away without stopping it lapses on
 * the server after `LAPSE_MS`.
 *
 * @returns {Promise<{ caughtUp: () => Promise<void>, stop: () => Promise<void> } | undefined>}
 *   undefined where every name stays held until `deadline`, never where it is `Infinity`
 */
async function delivering({ nc, jsm, inboxPrefix, views, clock }, stream, filter, { deliverPolicy, startSeq, onMessage, deadline }) {
  const inbox = createInbox(inboxPrefix);
  let received = 0;
  const subscription = nc.subscribe(inbox, {
    callback: (error, message) => {
      if (error) return;
      received += 1;
      onMessage(message);
    },
  });
  let name;
  try {
    name = await createdOnAFreeName(jsm, stream, views(), { filter_subject: filter, deliver_subject: inbox, ack_policy: 'none', deliver_policy: deliverPolicy, ...(startSeq === undefined ? {} : { opt_start_seq: startSeq }), inactive_threshold: nanos(LAPSE_MS), mem_storage: true, num_replicas: 1 }, { clock, deadline });
  } finally {
    if (name === undefined) subscription.unsubscribe();
  }
  if (name === undefined) return undefined;
  return {
    caughtUp: (enough) => caughtUp(jsm, stream, name, () => received, { clock, enough }),
    stop: async () => {
      subscription.unsubscribe();
      await jsm.consumers.delete(stream, name).catch(() => {});
    },
  };
}

/**
 * Makes the consumer under the first of `names`, from a random one on, that no other consumer
 * holds. While every one is held, by views of the member's other operations or by ones whose maker
 * went away before stopping them, it tries again, on the clock, until `deadline`, trying each name at
 * least once. A name held by a view whose maker is gone is free again once the server lapses it.
 *
 * @returns {Promise<string | undefined>} the name, or undefined at the deadline
 */
async function createdOnAFreeName(jsm, stream, names, config, { clock, deadline }) {
  for (;;) {
    const start = Math.floor(Math.random() * names.length);
    for (let offset = 0; offset < names.length; offset += 1) {
      const name = names[(start + offset) % names.length];
      try {
        await jsm.consumers.add(stream, { ...config, name });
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
export function isHeld(error) {
  const code = error?.api_error?.err_code ?? error?.code;
  return code === CONSUMER_EXISTS;
}

/**
 * Every message on `filter` in `stream`, oldest first; with `lastPerSubject`, only each subject's
 * last, as a bucket's current entries; with `after`, only those after that sequence, and with
 * `most`, the oldest `most` of them. It waits for a view as long as every one of the member's is
 * held, since a view is held no longer than the operation that made it, or until the server lapses
 * the one a gone maker left.
 *
 * @returns {Promise<object[]>} the messages, each with `subject`, `seq`, `time`, `headers` and `data`
 */
export async function listing(connection, stream, filter, { lastPerSubject = false, after, most = Infinity } = {}) {
  const messages = [];
  const view = await delivering(connection, stream, filter, {
    ...deliveryFrom({ lastPerSubject, after }),
    onMessage: (message) => messages.push(stored(message)),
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
 * message first, then each one written after, each handed to `onEntry` as it arrives. The caller
 * stops it when the operation that needs it ends.
 *
 * @returns {Promise<{ caughtUp: () => Promise<void>, stop: () => Promise<void> } | undefined>}
 *   `caughtUp` resolves once `onEntry` has been handed everything the filter held; undefined where
 *   no view could be made by `deadline`
 */
async function following(connection, stream, filter, onEntry, deadline) {
  return delivering(connection, stream, filter, { deliverPolicy: 'last_per_subject', onMessage: (message) => onEntry(stored(message)), deadline });
}

/**
 * A delivered message with its place in its stream, read from its acknowledgement subject:
 * `$JS.ACK.<stream>.<consumer>.<delivered>.<stream seq>.<consumer seq>.<time>.<pending>`, with a
 * domain and an account hash after `$JS.ACK.` in the longer form.
 */
function stored(message) {
  const tokens = message.reply.split('.');
  const at = tokens.length === 9 ? 5 : 7;
  return Object.freeze({
    subject: message.subject,
    seq: Number(tokens[at]),
    time: dateAt(Number(BigInt(tokens[at + 2]) / 1_000_000n)),
    headers: message.headers,
    data: message.data,
    string: () => message.string(),
    json: () => message.json(),
  });
}

export { BUCKETS };
