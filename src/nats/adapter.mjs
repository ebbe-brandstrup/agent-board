import { asPort } from '../adapter.mjs';
import { noMessage, refuseUnlessRecipient } from '../forwarder/decisions.mjs';
import { ASKS, postRequest, readRequest } from '../forwarder/requests.mjs';
import { leaseSlice } from '../forwarder/liveness.mjs';
import { answerOfPost, submitPost, submitRead } from '../forwarder/submission.mjs';
import { BoardId, requireBoardId } from '../ids.mjs';
import { requireMemberId } from '../member-id.mjs';
import { handedMessage, parseRecord } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { asRefusal, BUCKETS, connectBoard, isLive, reconnecting } from './board-client.mjs';
import { grantedToPost, readRecords } from './history.mjs';
import { STREAM } from './layout.mjs';
import { requestsOf } from './request-slots.mjs';
import { postFilters, readableFilters } from './permissions.mjs';
import { SUBJECTS } from './subjects.mjs';
import { unreadOf } from './unread.mjs';
import { lastWakeOf, withHandOverReleased, withRunStarted, withWake } from '../wake-record.mjs';
import { wakeRecordsOf } from './wake-records.mjs';
import { natsMemberRecords } from './member-records.mjs';
import { memberRecordOperations } from '../member-records.mjs';
import { harnessLives as harnessLivesHere } from '../harness-process.mjs';

/** How long one pull of the listener's consumer waits for a message before it is made again. */
const PULL_MS = 30_000;
const json = (value) => JSON.stringify(value);

/**
 * The NATS board's port. It reaches the server as the member whose keeper `BOARD_KEEPER` names, so
 * that member is the caller: an operation naming another member as its sender, reader or listener is
 * refused `not-granted`, as the server refuses it too.
 *
 * Every record of the board is written by a forwarder (`forwarding.mjs`), so a member's post and
 * read are requests, submitted as on every board (`submission.mjs`): each goes to one of the
 * member's slots, and is refused `outbox-full` where every slot holds a request.
 *
 * Everything else is read under the member's grants, from the records a forwarder wrote: a message
 * by its id is looked for among the addresses the member may read, so a message it may not read is
 * `unknown-message`, as an id the board does not hold is, and the member cannot tell the two apart.
 *
 * `take` is the member's durable listener: a message is settled for listening by its
 * acknowledgement, and one taken and not acknowledged holds back the later ones and is taken again
 * once the `redelivery` lease has passed. A receiver's unread messages are looked for as `unread.mjs` says,
 * and its member's wake record is kept as `wake-records.mjs` says. A member's record is kept as
 * `nats/member-records.mjs` says, and read and written through the operations `member-records.mjs`
 * gives every board, with its harness process checked through `harnessLives`.
 *
 * Every operation settles `no-board` once the connection closes, whatever it waits on. A post and a
 * read settle so step by step, through their door, so a request that may have been written is
 * answered queued rather than as though nothing were sent (`submission.mjs`). An operation begun
 * after the connection was lost, or could not be made, makes it again, so a process that goes on
 * past a `no-board`, such as a watching recorder, reaches a server that is back. Once `close` is
 * called, every operation is refused `no-board` and none connects again, so a closed port holds
 * no connection open.
 *
 * @param {{ server: string, ca?: string }} config
 * @param {Record<string, string | undefined>} env the environment, for `BOARD_KEEPER`
 * @param {import('../timing.mjs').Timing} timing the clock the port reads
 * @param {{ harnessLives?: (recorded: object | undefined) => Promise<'alive' | 'gone' | 'unknown'> }} [checks]
 *   how a recorded harness process is checked; on this host, by default
 * @returns {{ port: import('../adapter.mjs').BoardPort, close: () => Promise<void> }}
 */
export function openNatsBoard(config, env, timing, { harnessLives = harnessLivesHere } = {}) {
  const connection = reconnecting(() => connectBoard(config, env.BOARD_KEEPER, timing).then((made) => withReceiversParts(made, timing.clock)), config.server);
  const run = (operation, settled) => async (...args) => {
    try {
      const opened = await connection.open();
      return await settled(opened, operation(opened, ...args));
    } catch (error) {
      throw asRefusal(error, config.server);
    }
  };
  /** An operation that settles `no-board` as a whole once the connection closes. */
  const as = (operation) => run(operation, (opened, work) => opened.whileOpen(work));
  /** A submission, whose door settles each step itself, on the connection as it is then, so it knows whether its request may be written. */
  const submitting = (operation) => run(operation, (_, work) => work);
  const members = memberRecordOperations(natsMemberRecords(as), { clock: timing.clock, harnessLives, armedReceiver: as(armedReceiver) });
  const port = asPort({
    post: submitting((client, message) => post(client, connection, message, timing)),
    take: as((client, member, options) => take(client, member, options, timing)),
    markRead: submitting((client, id, reader) => markRead(client, connection, id, reader, timing)),
    heartbeat: members.heartbeat,
    recordBaseline: members.recordBaseline,
    recordLayer: members.recordLayer,
    memberRecord: members.memberRecord,
    memberState: members.memberState,
    facts: as(facts),
    present: members.present,
    posts: as(posts),
    show: as(show),
    nextUnread: as((client, member, options) => nextUnread(client, member, options, timing.clock)),
    startRun: as(startRun),
    commitWake: as(commitWake),
    releaseHandOver: as(releaseHandOver),
    armReceiver: as(armReceiver),
    armedReceiver: as(armedReceiver),
    unreadCount: as(unreadCount),
    lastWake: as(lastWake),
    records: as(records),
    mayPost: as(mayPost),
  });
  return { port, close: connection.close };
}

/** A connection's client, with the member's unread messages and wake record kept over it. */
function withReceiversParts(made, clock) {
  const unreadRef = {};
  const wakes = wakeRecordsOf(made, made.member, (ids) => unreadRef.unread.readAmong(ids));
  unreadRef.unread = unreadOf(made, made.member, wakes, clock);
  return { ...made, unread: unreadRef.unread, wakes };
}

/** @throws {BoardRefusal} `not-granted` where `member` is not the member whose credential the board was reached with */
function requireCaller(client, member) {
  if (!requireMemberId(member).equals(client.member)) {
    throw new BoardRefusal('not-granted', `this credential is ${client.member}'s, so it does not act as ${member}`);
  }
}

async function post(client, connection, { from, to, text, replyTo, id }, timing) {
  requireCaller(client, from);
  const request = postRequest({ to, text, replyTo });
  const asked = { message: id ?? BoardId.fresh(timing.clock) };
  const address = { to: request.to, id: asked.message, from };
  refuseUnlessAddressable(client, address);
  const door = requestsOf(connection, timing.clock, {
    held: async (now) => {
      const stored = await now.get(STREAM, SUBJECTS.post(address));
      return stored === null ? undefined : parseRecord(stored.string());
    },
    posted: (now) => readableMessage(now, asked.message),
  });
  const settled = await submitPost(door, asked, request, { from, clock: timing.clock, forwarderAskedEvery: leaseSlice(timing.leases.forwarder), reachWithin: timing.leases.connection });
  return answerOfPost(asked.message.toString(), settled);
}

/**
 * Refuses a post the member's credential could never see recorded, in the board's own words: one to
 * a member whose id has a length the member addresses no one of, as where it may address no one.
 * The forwarder refuses every other post its grants do not allow, with the same reason.
 *
 * @throws {BoardRefusal} `not-granted`
 */
function refuseUnlessAddressable(client, address) {
  const from = requireMemberId(address.from);
  const filter = SUBJECTS.postsFrom(from, requireMemberId(address.to).segments.length);
  if (!readableFilters(client.permissions, from).includes(filter)) throw new BoardRefusal('not-granted', `${address.from} may not post to ${address.to}`);
}

/** @returns {Promise<import('../records.mjs').Post | undefined>} the message `id`, where the member may read it */
async function readableMessage(client, id) {
  for (const filter of postFilters(client.permissions)) {
    const stored = await client.get(STREAM, SUBJECTS.withId(filter, id));
    if (stored !== null) return parseRecord(stored.string());
  }
  return undefined;
}

/**
 * @returns {Promise<import('../records.mjs').Post>} the message `id`
 * @throws {BoardRefusal} `unknown-message` where the board holds no message of that id the member may
 *   read, the same answer whether it holds one the member may not read or none
 */
async function messageFor(client, id) {
  const found = await readableMessage(client, id);
  if (found === undefined) throw noMessage(id);
  return found;
}

async function markRead(client, connection, id, reader, timing) {
  requireCaller(client, reader);
  const message = BoardId.parse(String(id));
  const found = await client.whileOpen(messageFor(client, message));
  refuseUnlessRecipient(found, reader, message);
  const asked = { message, fact: ASKS.read, attempt: BoardId.fresh(timing.clock) };
  const door = requestsOf(connection, timing.clock, { held: (now) => now.get(STREAM, SUBJECTS.fact('read', found)) });
  return submitRead(door, asked, readRequest(), { clock: timing.clock, forwarderAskedEvery: leaseSlice(timing.leases.forwarder), reachWithin: timing.leases.connection });
}

async function facts(client, reader, id) {
  requireCaller(client, reader);
  const found = await readableMessage(client, BoardId.parse(String(id)));
  if (found === undefined) return {};
  const times = {};
  for (const kind of ['delivered', 'read', 'answered']) {
    const fact = await client.get(STREAM, SUBJECTS.fact(kind, found));
    if (fact !== null) times[kind] = parseRecord(fact.string()).at;
  }
  return times;
}

async function show(client, reader, id) {
  requireCaller(client, reader);
  return messageFor(client, BoardId.parse(String(id)));
}

async function posts(client, reader, from) {
  requireCaller(client, reader);
  const filters = readableFilters(client.permissions, requireMemberId(from));
  if (filters.length === 0) throw new BoardRefusal('not-granted', `${reader} may not read the posts of ${from}`);
  const stored = (await Promise.all(filters.map((filter) => client.list(STREAM, filter)))).flat().sort((a, b) => a.seq - b.seq);
  return stored.map((one) => parseRecord(one.string()));
}

/**
 * @param {object} client a member's client
 * @param {import('../member-id.mjs').MemberId} member
 * @param {{ timeout?: number }} [wait]
 * @param {import('../timing.mjs').Timing} timing the clock the wait is read on, and the redelivery lease
 */
export async function take(client, member, { timeout } = {}, { clock, leases }) {
  requireCaller(client, member);
  const listener = SUBJECTS.listener(member);
  await listenerAfter(client, listener, member, leases.redelivery);
  const deadline = timeout === undefined ? Infinity : clock.now() + timeout;
  for (;;) {
    const pulled = await client.pullOne(STREAM, listener, Math.min(PULL_MS, deadline - clock.now()));
    if (pulled !== undefined) return taken(client, pulled);
    if (clock.now() >= deadline) return undefined;
  }
}

/**
 * Makes the member's durable listener, which hands a taken message again once `redelivery`
 * milliseconds have passed without its acknowledgement, or, where it exists already under another
 * length, as one made under another setting, gives it this one.
 *
 * Both are one request, which states the listener's whole configuration and asks the server to make
 * it or update it, on the subject that makes the member's listener and nothing else. The library's
 * `update` would first ask for the consumer's information, a request the member's permissions do not
 * admit for its listener and need not: the board states every field of the listener, so it has
 * nothing to read back.
 */
async function listenerAfter(client, listener, member, redelivery) {
  await client.jsm.consumers.addOrUpdate(STREAM, {
    durable_name: listener,
    filter_subject: SUBJECTS.postsTo(member),
    ack_policy: 'explicit',
    ack_wait: redelivery * 1_000_000,
    max_ack_pending: 1,
    deliver_policy: 'all',
  });
}

/**
 * A message taken, whose acknowledgement is published and flushed to the server rather than asked
 * for and waited on: a message taken is the taker's whatever becomes of its acknowledgement, which
 * the server hands the message again for where it did not arrive.
 */
function taken(client, pulled) {
  return {
    message: handedMessage(parseRecord(pulled.string())),
    ack: async () => {
      client.nc.publish(pulled.reply, '+ACK');
      await client.nc.flush();
    },
  };
}

async function armReceiver(client, member, receiver) {
  requireCaller(client, member);
  await (await client.bucket(BUCKETS.receivers)).put(SUBJECTS.memberKey(member), json({ receiver: requireBoardId(receiver).toString() }));
}

async function armedReceiver(client, member) {
  requireCaller(client, member);
  const [entry] = await client.list(`KV_${BUCKETS.receivers}`, `$KV.${BUCKETS.receivers}.${SUBJECTS.memberKey(member)}`, { lastPerSubject: true });
  return entry !== undefined && isLive(entry) ? BoardId.parse(JSON.parse(new TextDecoder().decode(entry.data)).receiver) : undefined;
}

async function nextUnread(client, member, { session, timeout, except = [] } = {}, clock) {
  requireCaller(client, member);
  requireSessionId(session);
  return client.unread.next(session, timeout === undefined ? Infinity : clock.now() + timeout, except.map(String));
}

async function unreadCount(client, member, session) {
  requireCaller(client, member);
  return client.unread.count(requireSessionId(session));
}

async function commitWake(client, member, { session, ids, at, follows }) {
  requireCaller(client, member);
  return client.wakes.change((record, read) => withWake(record, { session, ids, at, follows }, read));
}

async function releaseHandOver(client, member, { session, ids }) {
  requireCaller(client, member);
  await client.wakes.change((record, read) => withHandOverReleased(record, { session, ids }, read));
}

async function lastWake(client, member) {
  requireCaller(client, member);
  return lastWakeOf((await client.wakes.read()).record);
}

async function startRun(client, member, session) {
  requireCaller(client, member);
  await client.wakes.change((record, read) => withRunStarted(record, { session }, read));
}

async function records(client, reader, { after } = {}) {
  requireCaller(client, reader);
  return readRecords(client, after);
}

async function mayPost(client, member) {
  requireCaller(client, member);
  return grantedToPost(client);
}
