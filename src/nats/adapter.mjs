import { asPort } from '../adapter.mjs';
import { refuseUnlessRecipient } from '../forwarder/message-shown.mjs';
import { ASKS, postRequest, readRequest, requestFileName } from '../forwarder/requests.mjs';
import { answerOfPost, submitPost, submitRead } from '../forwarder/submission.mjs';
import { BoardId } from '../ids.mjs';
import { requireMemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { unlessStopped } from './asking-again.mjs';
import { connectBoard } from './connect.mjs';
import { stopOfTheRun } from './failures.mjs';
import { finishingBy, patienceOf } from './letting-go.mjs';
import { reconnecting } from './reconnecting.mjs';
import { grantedToPost, readRecords } from './history.mjs';
import { inbox } from './inbox.mjs';
import { refuseUnlessMayListPosts } from '../listing.mjs';
import { BUCKETS, STREAM } from './layout.mjs';
import { isSettledAsRecorded } from '../records.mjs';
import { requestsOf } from './request-slots.mjs';
import { factsAnswered, handedItem } from '../unreadable.mjs';
import { isHeldAt, itemOf, postAt, readableMessage, shownMessage } from './messages.mjs';
import { postFilters } from './permissions.mjs';
import { publishedListFor } from './member-lists.mjs';
import { publishedSuccessorOf } from './retirements.mjs';
import { withStates } from '../member-list.mjs';
import { SUBJECTS } from './subjects.mjs';
import { thread, threads } from './threads.mjs';
import { unreadOf } from './unread.mjs';
import { conversationsUnder, lastWakeOf, withHandOverReleased, withRunStarted, withWake } from '../wake-record.mjs';
import { EMPTY_TURN_RECORD, parseTurnRecord, serialiseTurnRecord } from '../turn-record.mjs';
import { ownRecordOf } from './own-records.mjs';
import { wakeRecordsOf } from './wake-records.mjs';
import { natsMemberRecords } from './member-records.mjs';
import { memberRecordOperations } from '../member-records.mjs';
import { harnessLives as harnessLivesHere } from '../harness-process.mjs';

/** How long one pull of the listener's consumer waits for a message before it is made again. */
const PULL_MS = 30_000;
/**
 * The least a pull asks the server to wait, however little time its caller has left. The server may
 * let a pull that waits a moment end before it hands over a message it holds, so this is the time it
 * has for that, counted from when the pull reaches it and not shortened by a slow link.
 */
const LEAST_PULL_MS = 250;
/** The least time from one look to the next, so a server that answers each at once is not asked without pause. */
const LOOK_PACE_MS = 500;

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
 * and its member's wake record and turn record are kept as `own-records.mjs` says. A member's record is kept as
 * `nats/member-records.mjs` says, and read and written through the operations `member-records.mjs`
 * gives every board, with its harness process checked through `harnessLives`.
 *
 * Every operation settles once the connection closes, whatever it waits on: `not-granted` where the
 * server closed it for the credential, as when the member is revoked, and `no-board` otherwise. A
 * post and a read settle so step by step, through their door, so a request that may have been written is
 * answered queued rather than as though nothing were sent (`submission.mjs`). An operation begun
 * after the connection was lost, or could not be made, makes it again, so a process that goes on
 * past a `no-board`, such as a watching recorder, reaches a server that is back. Once `close` is
 * called, every operation is refused `no-board` and none connects again, so a closed port holds
 * no connection open.
 *
 * @param {{ server: string, ca?: string }} config
 * @param {Record<string, string | undefined>} env the environment, for `BOARD_KEEPER`
 * @param {import('../timing.mjs').Timing} timing the clock the port reads, and the stop of the command, where
 *   it gives one, which ends every operation of the port's but a submission with its reason, wherever that waits, and
 *   refuses one begun after it so; `close` then lets go of what they held on the server (`patienceOf`). Its
 *   deadline and its `finishingStop` end the wait for the first connection (`reconnecting`), and for a command that
 *   gives a `finishingStop` they bound every operation once the board was reached, and `close` (`finishingBy`)
 * @param {{ harnessLives?: (recorded: object | undefined) => Promise<'alive' | 'gone' | 'unknown'>, connect?: typeof connectBoard }} [reaches]
 *   how a recorded harness process is checked, on this host by default; and how the server is connected to
 * @returns {{ port: import('../adapter.mjs').BoardPort, close: (how?: { gaveUp?: boolean }) => Promise<void> }} `close` waits for
 *   nothing where the command gave up on the board before it answered, as a connect under way may never be answered
 */
export function openNatsBoard(config, env, timing, { harnessLives = harnessLivesHere, connect = connectBoard } = {}) {
  const recordsItsEnd = timing.finishingStop !== undefined;
  const patience = patienceOf({ ...timing, signal: timing.signal ?? timing.finishingStop, deadline: recordsItsEnd ? timing.deadline : Infinity });
  const connection = reconnecting(() => patience.asking(() => connect(config, env.BOARD_KEEPER, timing, patience)).then(withReceiversParts), config.server, { signal: timing.signal, untilReached: { signal: timing.finishingStop, deadline: timing.deadline, clock: timing.clock }, boundReconnects: !recordsItsEnd });
  const finishing = recordsItsEnd ? finishingBy(patience, config.server, timing.requestWait) : (work) => work;
  /** An operation that settles as a whole once the connection closes. `reachedBy(...args)` is how long it waits for the first connection, where that is not until the command's deadline. */
  const as = (operation, reachedBy = () => undefined) => async (...args) => {
    if (timing.signal?.aborted) throw stopOfTheRun(timing.signal.reason);
    return finishing(unlessStopped(() => connection.whileOpen((opened) => operation(opened, ...args), { reachedBy: reachedBy(...args) }), timing.signal));
  };
  /** An operation asked as its first argument, `requireCaller` asked of it first, so the operation itself never asks. */
  const asCaller = (operation, reachedBy) => as((client, caller, ...asked) => {
    requireCaller(client, caller);
    return operation(client, caller, ...asked);
  }, reachedBy);
  /** A submission, whose door settles each step itself, on the connection as it is then, so it knows whether its request may be written. */
  const submitting = (operation) => (...args) => finishing(connection.open().then((client) => operation(client, ...args)));
  /** A message that waits already is handed over whatever the time limit, so a listener has a request's wait at least to reach the board in. */
  const reachedForOneLook = () => Math.max(timing.deadline, timing.clock.now() + timing.requestWait);
  const members = memberRecordOperations(natsMemberRecords(as), { clock: timing.clock, harnessLives });
  const successorOf = as((client, member) => publishedSuccessorOf(client, requireMemberId(member)));
  const lookUps = { memberState: members.memberState, successorOf };
  const port = asPort({
    post: submitting((client, message) => post(client, connection, message, timing)),
    take: asCaller((client, member, options) => take(client, member, options, timing), reachedForOneLook),
    markRead: submitting((client, id, reader) => markRead(client, connection, id, reader, timing)),
    recordInTheLog: submitting((client, member, asked) => recordInTheLog(client, connection, member, asked, timing)),
    heartbeat: members.heartbeat,
    recordBaseline: members.recordBaseline,
    recordLayer: members.recordLayer,
    memberState: members.memberState,
    successorOf,
    members: asCaller(async (client) => withStates(await publishedListFor(client), lookUps)),
    threads: asCaller((client, _reader, asked) => threads(client, asked, lookUps, config.server)),
    thread: asCaller((client, _reader, id) => thread(client, id)),
    facts: asCaller(facts),
    present: members.present,
    ownPresence: members.ownPresence,
    posts: asCaller(posts),
    inbox: asCaller((client, _reader, whose, asked) => inbox(client, requireMemberId(whose), asked)),
    show: asCaller(show),
    nextUnread: asCaller((client, member, options) => nextUnread(client, member, options)),
    startRun: asCaller(startRun),
    conversationsUnder: asCaller(conversationsOf),
    commitWake: asCaller((client, member, wake) => commitWake(client, member, wake)),
    releaseHandOver: asCaller(releaseHandOver),
    armedReceiver: members.armedReceiver,
    unreadCount: asCaller((client, member, session, holder) => unreadCount(client, member, { session, holder })),
    lastWake: asCaller(lastWake),
    turn: asCaller(turn),
    changeTurn: asCaller(changeTurn),
    records: asCaller((client, _reader, { after } = {}) => readRecords(client, after)),
    mayPost: asCaller((client) => grantedToPost(client)),
  });
  return { port, close: async ({ gaveUp = false } = {}) => { if (!gaveUp) await finishing(connection.close()); } };
}

/** A connection's client, with the member's unread messages, wake record and turn record kept over it. */
function withReceiversParts(made) {
  const unreadRef = {};
  const wakes = wakeRecordsOf(made, made.member, (ids) => unreadRef.unread.noLongerUnreadAmong(ids));
  unreadRef.unread = unreadOf(made, made.member, wakes);
  const turns = ownRecordOf(made, made.member, { bucket: BUCKETS.turns, empty: EMPTY_TURN_RECORD, parse: parseTurnRecord, serialise: serialiseTurnRecord });
  return { ...made, unread: unreadRef.unread, wakes, turns };
}

/** @throws {BoardRefusal} `not-granted` where `member` is not the member whose credential the board was reached with */
function requireCaller(client, member) {
  if (!requireMemberId(member).equals(client.member)) {
    throw new BoardRefusal('not-granted', `this credential is ${client.member}'s, so it does not act as ${member}`);
  }
}

async function post(client, connection, { from, to, text, id, recordedBy, ...given }, timing) {
  const writer = recordedBy ?? from;
  requireCaller(client, writer);
  const request = postRequest({ to, text, ...given, recordFrom: recordedBy === undefined ? undefined : from });
  const asked = { message: id ?? BoardId.fresh(timing.clock) };
  const address = { to: request.to, id: asked.message, from };
  const door = requestsOf(connection, timing.clock, {
    held: (now) => postAt(now, address),
    posted: async (now) => (await readableMessage(now, asked.message))?.post(),
  });
  const settled = await submitPost(door, asked, request, { from: writer, timing, reachWithin: timing.leases.connection });
  return answerOfPost(asked.message.toString(), settled);
}

async function markRead(client, connection, id, reader, timing) {
  requireCaller(client, reader);
  const message = BoardId.parse(String(id));
  const found = await client.whileOpen(shownMessage(client, message));
  refuseUnlessRecipient({ to: found.isToTheMember ? client.member : undefined }, reader, message);
  const asked = { message, fact: ASKS.read, attempt: BoardId.fresh(timing.clock) };
  const door = requestsOf(connection, timing.clock, { held: async (now) => await isHeldAt(now, found.subjectOf('read')) || undefined });
  return submitRead(door, asked, readRequest(), { timing, reachWithin: timing.leases.connection });
}

async function recordInTheLog(client, connection, member, { about, request }, timing) {
  requireCaller(client, member);
  const asked = { message: about, fact: ASKS[request.kind], attempt: BoardId.fresh(timing.clock) };
  const outcome = SUBJECTS.done(member, requestFileName(asked));
  const door = requestsOf(connection, timing.clock, { held: async (now) => await isHeldAt(now, outcome) || undefined });
  return submitRead(door, asked, request, { timing, reachWithin: timing.leases.connection });
}

async function facts(client, reader, id) {
  const found = await readableMessage(client, BoardId.parse(String(id)));
  if (found === undefined) return {};
  const { facts: held, log } = await found.facts();
  return factsAnswered(held, log());
}

async function show(client, reader, id) {
  return (await shownMessage(client, BoardId.parse(String(id)))).post();
}

async function posts(client, reader, from, { after } = {}) {
  const filter = SUBJECTS.postsFrom(requireMemberId(from));
  refuseUnlessMayListPosts(reader, from, postFilters(client.permissions).includes(filter));
  const place = after === undefined ? undefined : (await shownMessage(client, after)).place;
  return (await client.list(STREAM, filter, { after: place })).map(itemOf).filter((item) => item !== undefined);
}

/**
 * The member's next message from its listener, looked for until `timeout` has passed, or its command's
 * deadline where that comes first, as reaching the board took some of the time, and once at least. Each look states the listener before it pulls, so one removed from the server while the
 * wait goes on is made again, and hands over the board's messages to the member from the first.
 *
 * Each request of a look waits for its answer only so long (`requestWait`) and is waited for until
 * then, so a message the server hands over is not left untaken, and nothing is asked once this has
 * answered. So the wait runs past that end by the rest of the look under way as it passes: the
 * server's answers to a statement and a pull of `LEAST_PULL_MS` at least, 10.25 s at most. A message
 * that waits as the wait begins is heard, whatever `timeout` is, where the server answers in that time.
 * A wait whose last look the server left unanswered is refused, whatever it answered before, as a message may
 * have come since the last answer.
 *
 * A server that fails to make the listener, as one still removing the member's last does, is asked again at the
 * next look, and its failure ends the wait once it has failed so at every look for the connection lease, or at the last.
 *
 * A message taken is the taker's whatever becomes of its acknowledgement, which is published and
 * flushed to the server rather than asked for and waited on, since the server hands the message again
 * where it did not arrive. What the server hands over that is at no message's subject, or is
 * settled as it was recorded (`isSettledAsRecorded`), is acknowledged and passed over, and the next
 * is looked for at once, whatever is left of the wait, so it holds back none of the member's messages.
 *
 * @param {object} client a member's client
 * @param {import('../member-id.mjs').MemberId} member the member it is the client of
 * @param {{ timeout?: number }} [wait]
 * @param {{ leases: { redelivery: number, connection: number }, deadline: number }} timing
 * @returns {Promise<{ message: object, ack: () => Promise<void> } | undefined>} undefined where the
 *   wait ends with no message
 * @throws {BoardRefusal} `no-board` where the look it ends with was not answered
 * @throws the server's failure to make the listener, where the wait ends with it
 */
export async function take(client, member, { timeout } = {}, { leases, deadline: commandEnds }) {
  const { clock } = client;
  const deadline = Math.min(clock.now() + (timeout ?? Infinity), commandEnds);
  let failingSince;
  for (;;) {
    const paced = Math.min(clock.now() + LOOK_PACE_MS, deadline);
    const { answered, failure, message: pulled } = await lookedOnce(client, member, deadline, leases.redelivery);
    failingSince = failure === undefined ? undefined : failingSince ?? clock.now();
    if (failure !== undefined && clock.now() - failingSince >= leases.connection) throw failure;
    const message = pulled === undefined ? undefined : itemOf(pulled);
    if (message !== undefined && !isSettledAsRecorded(message)) return { message: handedItem(message), ack: () => client.acknowledge(pulled.reply) };
    if (pulled !== undefined) {
      await client.acknowledge(pulled.reply);
      continue;
    }
    if (clock.now() < paced) await clock.sleep(paced - clock.now());
    if (clock.now() < deadline) continue;
    if (failure !== undefined) throw failure;
    if (!answered) throw new BoardRefusal('no-board', "the board's server left the last look for a message unanswered, over a connection that is open, so whether one waits is not known");
    return undefined;
  }
}

/** One look for the member's next message, as `pullOne` gives it; not answered either where the server left the listener's statement so or failed at it, with that `failure`. */
async function lookedOnce(client, member, deadline, redelivery) {
  const config = listenerOf(member, redelivery);
  const { stated, failure } = await client.stateConsumer(STREAM, config);
  if (!stated) return { answered: false, failure };
  const left = deadline - client.clock.now();
  return client.pullOne(STREAM, config.durable_name, Math.max(LEAST_PULL_MS, Math.min(PULL_MS, left)));
}

/**
 * The member's durable listener, which hands a taken message again once `redelivery` milliseconds
 * have passed without its acknowledgement. It is the whole configuration, stated in one request that
 * makes the listener or, where it exists under another length, as one made under another setting,
 * gives it this one, on the subject that makes the member's listener and nothing else. The library's
 * `update` would first ask for the consumer's information, a request the member's permissions do not
 * admit for its listener and need not: the board states every field of the listener, so it has
 * nothing to read back.
 */
function listenerOf(member, redelivery) {
  return {
    durable_name: SUBJECTS.listener(member),
    filter_subject: SUBJECTS.postsTo(member),
    ack_policy: 'explicit',
    ack_wait: redelivery * 1_000_000,
    max_ack_pending: 1,
    deliver_policy: 'all',
  };
}

async function nextUnread(client, member, { session, holder, timeout, except = [] } = {}) {
  requireSessionId(session);
  return client.unread.next({ session, holder }, timeout === undefined ? Infinity : client.clock.now() + timeout, except.map(String));
}

async function unreadCount(client, member, { session, holder }) {
  return client.unread.count({ session: requireSessionId(session), holder });
}

async function commitWake(client, member, { session, ids, at, follows, holder }) {
  return client.wakes.change((record, noLongerUnread) => withWake(record, { session, ids, at, follows, holder }, noLongerUnread));
}

async function releaseHandOver(client, member, { session, ids, holder }) {
  await client.wakes.change((record, noLongerUnread) => withHandOverReleased(record, { session, ids, holder }, noLongerUnread));
}

async function lastWake(client) {
  return lastWakeOf((await client.wakes.read()).record);
}

async function turn(client) {
  return (await client.turns.read()).record;
}

async function changeTurn(client, member, change) {
  return client.turns.change(change);
}

async function startRun(client, member, session, { holder, keptForItsHolder, prompted } = {}) {
  await client.wakes.change((record, noLongerUnread) => withRunStarted(record, { session, holder, keptForItsHolder, prompted }, noLongerUnread));
}

async function conversationsOf(client, member, holder) {
  return conversationsUnder((await client.wakes.read()).record, holder);
}
