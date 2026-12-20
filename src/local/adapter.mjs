import path from 'node:path';
import { asPort } from '../adapter.mjs';
import { mayRead, refuseUnlessDefined } from '../grants.mjs';
import { BoardId } from '../ids.mjs';
import { handedMessage } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { boardFolder } from './board-folder.mjs';
import { clearStaleInOwnFolders, ownFoldersOf, removeInOwnFolder } from './board-folders.mjs';
import { localMemberRecords } from './member-records.mjs';
import { memberRecordOperations } from '../member-records.mjs';
import { harnessLives as harnessLivesHere } from '../harness-process.mjs';
import { isSettled, isShownTo, messageShownTo, refuseMarkUnlessRecipient, requestOrUndefined } from './forwarder.mjs';
import { forwarderStarter } from './forwarder-starter.mjs';
import { readGrants } from './grants-folder.mjs';
import { handedIds, handedTo, lastWakeOf, withHandOverReleased, withRunStarted, withWake } from '../wake-record.mjs';
import { commitWakeRecord, readWakeRecord } from './wake-records.mjs';
import { readOutbox, tidiedAway, writeIntoOutbox } from './outbox.mjs';
import { readLookUp, readViews } from './view-reads.mjs';
import { ViewNotRead } from './views.mjs';
import { grantedToPost, readRecords } from './history.mjs';
import { refuseUnlessMayListPosts } from '../listing.mjs';
import { forwarderAskDue, leaseSlice } from '../forwarder/liveness.mjs';
import { untilSettledOrDeadline } from '../deadline.mjs';
import { acknowledgeRequest, ASKS, parseRequest, postRequest, readRequest, requestFileName, serialiseRequest } from '../forwarder/requests.mjs';
import { answerOfPost, submitPost, submitRead } from '../forwarder/submission.mjs';

const POLL_MS = 20;
/** How long a submission tries to reach the board again after a failure: a board in a folder is there or it is not. */
const NO_RETRY_MS = 0;

/**
 * The local board's port. Every answer is read from the views the forwarder publishes from the
 * board's record (`view-reads.mjs`), never from the record, which only the forwarder opens; a
 * message counts once the publication mark covers it, so whatever one member is shown every member's
 * views show. A member's post and read go to its outbox as requests, and resolve once the views show
 * their outcome: the post's delivered fact or the read, or the refusal of this attempt; a read also
 * resolves, as queued, where the board has no forwarder to record it.
 * Listening hands over the posts to the member in the order the record holds them, passing over
 * those whose acknowledgement the views show or the member's outbox has asked for, and
 * acknowledging asks for it in the member's outbox, without waiting for the forwarder. Each command run
 * as a member, `post`, `take`, `markRead`, `heartbeat` and `posts`, first removes the requests in
 * that member's outbox whose outcome the views show.
 *
 * Every operation that makes, writes or removes anything in a member's folders, or reads its wake
 * record, `post`, `take`, `markRead`, `heartbeat`, `recordBaseline`, `recordLayer`, `posts`,
 * `startRun`, `commitWake`, `releaseHandOver`, `nextUnread`, `unreadCount` and `lastWake`, first asks the board's rule for them (`ownFoldersOf`)
 * and refuses `not-granted` or `bad-grants`, before anything in them is touched, for a user the rule
 * does not allow.
 *
 * The unread posts to a member are those its head lists unread, less, for each session, the ones
 * the member's wake record says were handed to its current run. The wake record is committed whole,
 * a version at a time (`wake-records.mjs`); each change drops the messages whose read the views show.
 *
 * A member's record is kept as `local/member-records.mjs` says, and read and written through the
 * operations `member-records.mjs` gives every board, with its harness process checked through
 * `harnessLives`.
 *
 * The board asks its starter (`forwarderStarter`) for a forwarder as a command opens it, at its
 * first operation, which waits for the answer, and again once each slice of the forwarder lease in
 * every wait that needs one: a post's or a read's for the forwarder's decision, which lasts only
 * while the board has a forwarder, and a `take`'s or a `nextUnread`'s for a message, as a listen or
 * a receiver waits, the last two no later than their timeout. Every wait, the opening's included, ends by
 * the command's deadline where it gives one. So a wait ends unanswered only where no
 * forwarder could be had, and a long wait has a forwarder started for it whenever none runs.
 *
 * @param {string} root the board folder
 * @param {import('../timing.mjs').Timing} timing the clock the port reads, the length of the
 *   staleness of a temporary file, and the command's deadline: every wait the board makes for the
 *   command, for a forwarder, a decision or a message, ends by then (`untilSettledOrDeadline`)
 * @param {{ running: string, env: Record<string, string | undefined>, harnessLives?: (recorded: object | undefined) => Promise<'alive' | 'gone' | 'unknown'> }} context
 *   the file of the command that is running, whose folder holds the `board` entry a forwarder is
 *   started from; the environment the forwarder is started with; and how a recorded harness
 *   process is checked, on this host by default
 * @returns {import('../adapter.mjs').BoardPort} whose `post` and `markRead` write their request and wait for
 *   the forwarder's decision for as long as the board has a forwarder (`submission.mjs`): `post`
 *   resolves `{ id, thread }` once the record holds it, or `{ id, queued: 'no-forwarder' }` where no
 *   forwarder could be had, leaving the request for the next to decide, and refuses
 *   `id-reused` for an id the record holds for a different post; `markRead` resolves `{ recorded: true }`,
 *   or `{ recorded: false, queued }` with the same reasons. A command that reads, `take`, `facts`,
 *   `show`, `posts`, `records`, `nextUnread` and `unreadCount`, answers at once from the last views,
 *   whatever holds the record, and a board nothing has been published for answers as one that holds
 *   nothing; such a read refuses `bad-record` for a view the forwarder did not publish. A post, a
 *   read and a listen or a receiver's wait meeting such a view still write their request or wait,
 *   as the forwarder decides from the record and publishes the view again. A
 *   post, a read or an acknowledgement is refused `outbox-full`, writing nothing, where the member's
 *   outbox holds `MAX_OUTBOX_ENTRIES` entries or more.
 */
export function openLocalBoard(root, timing, { running, env, harnessLives = harnessLivesHere }) {
  const folder = boardFolder(root);
  const starter = byTheDeadline(forwarderStarter(root, { timing, running, env }), timing);
  const timingAndStarter = { timing, starter };
  const waiting = { ...timing, askForForwarder: forwarderAskedForEachSlice(starter, timing) };
  const members = memberRecordOperations(localMemberRecords(folder, timing), { clock: timing.clock, harnessLives });
  return asPort(afterOpening(starter, {
    post: (message) => post(folder, message, timingAndStarter),
    take: (member, { timeout } = {}) => take(folder, member, timeout, waiting),
    markRead: (id, reader) => markRead(folder, id, reader, timingAndStarter),
    heartbeat: async (member, ttl) => {
      await tidyOutbox(folder, await ownFoldersOf(folder, member), timing);
      return members.heartbeat(member, ttl);
    },
    recordBaseline: members.recordBaseline,
    recordLayer: members.recordLayer,
    memberRecord: members.memberRecord,
    memberState: members.memberState,
    facts: (reader, id) => facts(folder, reader, id),
    present: members.present,
    posts: (reader, from) => posts(folder, reader, from, timing),
    nextUnread: (member, { session, timeout, except = [] } = {}) => nextUnread(folder, member, requireSessionId(session), timeout, new Set(except.map(String)), waiting),
    startRun: async (member, session) => {
      await changeWakeRecord(folder, member, (record, read) => withRunStarted(record, { session }, read), timing);
    },
    commitWake: (member, { session, ids, at, follows }) => changeWakeRecord(folder, member, (record, read) => withWake(record, { session, ids, at, follows }, read), timing),
    releaseHandOver: async (member, { session, ids }) => {
      await changeWakeRecord(folder, member, (record, read) => withHandOverReleased(record, { session, ids }, read), timing);
    },
    show: (reader, id) => show(folder, reader, id),
    armedReceiver: members.armedReceiver,
    unreadCount: (member, session) => unreadCount(folder, member, requireSessionId(session)),
    lastWake: async (member) => lastWakeOf((await readWakeRecord(await ownFoldersOf(folder, member))).record),
    records: (reader, { after } = {}) => readRecords(folder, reader, after),
    mayPost: (member) => grantedToPost(folder, member),
  }));
}

/**
 * The board's starter as every ask of this board reaches it: each ask is waited for no later than
 * the command's `deadline` (`untilSettledOrDeadline`), and one the deadline cuts off answers that no
 * forwarder could be had by then. The start it asked for goes on, and the next ask meets what it did.
 * The board hands no other starter to anything that asks, so no ask can miss the deadline.
 */
function byTheDeadline(starter, { clock, deadline }) {
  return { ensure: async () => (await untilSettledOrDeadline(starter.ensure(), deadline, clock)) ?? false };
}

/**
 * The board's operations, each waiting first for the one start of a forwarder the board asks of its
 * starter when it is opened, that is, at its first operation. An ask that fails is not kept: the
 * operation it failed is refused with its error, and the next operation asks again, so a fault
 * that passes does not refuse every operation of a process that keeps the board open.
 */
function afterOpening(starter, operations) {
  let opening;
  const opened = () => (opening ??= starter.ensure().catch((error) => {
    opening = undefined;
    throw error;
  }));
  return Object.fromEntries(Object.entries(operations).map(([name, operation]) => [name, async (...args) => {
    await opened();
    return operation(...args);
  }]));
}

/** The end of a wait given `timeout`: its timeout from now, or the command's deadline where that comes first. */
function waitsUntil(timeout, { clock, deadline }) {
  return Math.min(timeout === undefined ? Infinity : clock.now() + timeout, deadline);
}

/**
 * Asks the board's starter for a forwarder where an ask is due (`forwarderAskDue`), once each slice
 * of the forwarder lease across every wait of this board, so a listen or a receiver that waits on a
 * board with no forwarder has one started, as a post's wait does, where its user may start one. The
 * ask is waited for no later than the wait's `deadline` (`untilSettledOrDeadline`), so a wait with a
 * timeout ends at its timeout however long a start takes; a start still running then goes on, and
 * the next ask meets what it did.
 */
function forwarderAskedForEachSlice(starter, { clock, leases }) {
  let askedAt;
  return async (deadline) => {
    if (!forwarderAskDue({ askedAt, now: clock.now(), every: leaseSlice(leases.forwarder) })) return;
    askedAt = clock.now();
    await untilSettledOrDeadline(starter.ensure(), deadline, clock);
  };
}

async function post(folder, { from, to, text, replyTo, id }, { timing, starter }) {
  const asked = { message: id ?? BoardId.fresh(timing.clock) };
  const own = await ownFoldersOf(folder, from);
  await tidyOutbox(folder, own, timing);
  const grants = await readGrants(folder.grants);
  refuseUnlessDefined(grants, from);
  const held = () => unlessTheViewsCannotBeRead(async () => shownPost(grants, from, await readPost(folder, asked.message)), undefined);
  const settled = await submitPost(requestsOf(folder, own, held, { timing, starter }), asked, postRequest({ to, text, replyTo }), { from, timing, reachWithin: NO_RETRY_MS });
  return answerOfPost(asked.message, settled);
}

/**
 * Asks for the reader's read of a message (`submitRead`), once the grants define the reader and the
 * views show the read is one the forwarder takes: of a message the board holds, by its recipient.
 *
 * @returns {Promise<{ recorded: boolean }>}
 * @throws {BoardRefusal} `unknown-message` and `not-granted` as the forwarder refuses them
 */
async function markRead(folder, id, reader, { timing, starter }) {
  const own = await ownFoldersOf(folder, reader);
  await tidyOutbox(folder, own, timing);
  const asked = { message: id, fact: ASKS.read, attempt: BoardId.fresh(timing.clock) };
  const grants = await readGrants(folder.grants);
  refuseUnlessDefined(grants, reader);
  const post = await unlessTheViewsCannotBeRead(() => readPost(folder, id, reader), NOT_READ);
  if (post !== NOT_READ) refuseMarkUnlessRecipient(grants, reader, post, id);
  const held = () => unlessTheViewsCannotBeRead(async () => settledView(await readViews(folder, (views) => views.message(asked.message)), reader, asked), undefined);
  return submitRead(requestsOf(folder, own, held, { timing, starter }), asked, readRequest(), { timing, reachWithin: NO_RETRY_MS });
}

/**
 * The member's outbox and the views, as the door `submission.mjs` submits a request through: a
 * request is a file in the outbox, removed once the views show its outcome. Whether the board has
 * a forwarder is its starter's answer.
 */
function requestsOf(folder, own, held, { timing, starter }) {
  return {
    held,
    refusal: (name) => unlessTheViewsCannotBeRead(() => readViews(folder, (views) => views.refusal(own.member, name)), undefined),
    hasForwarder: () => starter.ensure(),
    write: (name, request) => writeRequest(own, name, request, timing),
  };
}

/** Writes a request into the member's outbox, as `writeIntoOutbox` does, and says what the request already there under its name asks for. */
async function writeRequest(own, name, request, { clock }) {
  const first = await writeIntoOutbox(own, { name, text: serialiseRequest(request) }, { now: clock.now });
  return { remove: () => removeInOwnFolder(own, path.join(own.outbox, name)), existing: first === undefined ? undefined : postAsked(own.member, first) };
}

/** The post the board holds, where the sender may read it, so another member's post under the same id is not seen. */
function shownPost(grants, member, post) {
  return isShownTo(grants, member, post) ? post : undefined;
}

/** What the request already in an outbox asks for, as a post of the outbox's member; undefined where it asks for none. */
function postAsked(member, text) {
  try {
    const { to, text: said, replyTo } = parseRequest(text);
    return { from: member, to, text: said, replyTo };
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

function settledView(view, member, asked) {
  return isSettled(view, member, asked) ? view : undefined;
}

/** What a read that cannot be had from the views gives where the caller asked for something else than undefined. */
const NOT_READ = Symbol('the views cannot be read');

/**
 * What `read` gives, or `otherwise` where a view it reads is lost or damaged (`ViewNotRead`). Only a
 * read on the way to writing a request, or one that waits for the forwarder's decision, takes it so:
 * the forwarder decides from the record and publishes the view again, so such a read writes its
 * request and waits, rather than refusing a request the forwarder could decide.
 */
async function unlessTheViewsCannotBeRead(read, otherwise) {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ViewNotRead) return otherwise;
    throw error;
  }
}

/**
 * Clears the member's stale temporary files, and removes its outbox requests whose outcome the views
 * show; where the views cannot be read, it removes none.
 */
async function tidyOutbox(folder, own, { clock, leases }) {
  await clearStaleInOwnFolders(own, clock.now(), leases.staleWrite);
  const { names } = await readOutbox(own.outbox);
  if (names.length === 0) return;
  const lookUp = await unlessTheViewsCannotBeRead(() => readLookUp(folder, own.member, { names, ids: names.map((name) => requestOrUndefined(name)?.message).filter((id) => id !== undefined) }), NOT_READ);
  if (lookUp === NOT_READ) return;
  const decided = tidiedAway({ record: lookUp, owner: own.member, names });
  for (const name of decided) await removeInOwnFolder(own, path.join(own.outbox, name));
}

async function take(folder, member, timeout, timing) {
  const own = await ownFoldersOf(folder, member);
  await tidyOutbox(folder, own, timing);
  const { clock } = timing;
  const deadline = waitsUntil(timeout, timing);
  for (;;) {
    const next = await unlessTheViewsCannotBeRead(() => firstUnacknowledged(folder, own), undefined);
    if (next !== undefined) return taken(own, next, timing);
    if (clock.now() >= deadline) return undefined;
    await timing.askForForwarder(deadline);
    await clock.sleep(Math.max(0, Math.min(POLL_MS, deadline - clock.now())));
  }
}

/**
 * The first post to the member whose acknowledgement neither the views show nor its outbox asks
 * for. The outbox is listed before the views are read: a request is tidied away only once the views
 * show its outcome, so a request missing from the listing is one the views then answer.
 */
async function firstUnacknowledged(folder, own) {
  const asked = await askedBy(own.outbox, ASKS.acknowledge);
  return readViews(folder, async (views) => {
    const next = (await views.head(own.member)).unacknowledged.find((id) => !asked.has(id));
    return next === undefined ? undefined : (await views.message(BoardId.parse(next), ['post'])).post;
  });
}

/** The ids of the messages for which the member's outbox asks for the fact `fact`. */
async function askedBy(outbox, fact) {
  const asked = new Set();
  for (const name of (await readOutbox(outbox)).names) {
    const request = requestOrUndefined(name);
    if (request?.fact === fact) asked.add(request.message.toString());
  }
  return asked;
}

/**
 * Waits for the oldest post to the member whose read its head does not show, that was not handed
 * to the current run of `session` and is not in `except`. The head is read before the wake record,
 * so a message read and dropped from the wake record between the two can be given here; the
 * receiver's check of the read once its wake is committed is what keeps it from a run that has read
 * it.
 */
async function nextUnread(folder, member, session, timeout, except, timing) {
  const own = await ownFoldersOf(folder, member);
  const { clock } = timing;
  const deadline = waitsUntil(timeout, timing);
  for (;;) {
    const post = await unlessTheViewsCannotBeRead(() => firstWaiting(folder, own, session, except), undefined);
    if (post !== undefined) return handedMessage(post);
    if (clock.now() >= deadline) return undefined;
    await timing.askForForwarder(deadline);
    await clock.sleep(Math.max(0, Math.min(POLL_MS, deadline - clock.now())));
  }
}

async function unreadCount(folder, member, session) {
  const own = await ownFoldersOf(folder, member);
  return readViews(folder, async (views) => (await waitingFor(views, own, session, new Set())).length);
}

/** The oldest unread post to the member that the run of `session` was not handed and `except` does not name; undefined for none. */
async function firstWaiting(folder, own, session, except) {
  return readViews(folder, async (views) => {
    const [next] = await waitingFor(views, own, session, except);
    return next === undefined ? undefined : (await views.message(BoardId.parse(next), ['post'])).post;
  });
}

/** The ids of the unread posts to the member, as of the views' mark, oldest first, that the run of `session` was not handed and `except` does not name. */
async function waitingFor(views, own, session, except) {
  const { unread } = await views.head(own.member);
  const handed = handedTo((await readWakeRecord(own)).record, session);
  return unread.filter((id) => !handed.has(id) && !except.has(id));
}

/**
 * Changes the member's wake record and commits it whole, reading it again and changing it again
 * where another of the member's receivers committed first.
 *
 * @param {(record: object, read: Set<string>) => object | undefined} change the record changed, given
 *   the ids it holds whose read the views show; undefined refuses the change
 * @returns {Promise<boolean>} whether the change was committed
 */
async function changeWakeRecord(folder, member, change, timing) {
  const own = await ownFoldersOf(folder, member);
  for (;;) {
    const { record, version } = await readWakeRecord(own);
    const changed = change(record, await readAmong(folder, own.member, handedIds(record)));
    if (changed === undefined) return false;
    if (await commitWakeRecord(own, version, changed, timing.clock.now)) return true;
  }
}

/**
 * The ids among `ids` whose read the views show. An id the member's head lists unread is not read,
 * so only the others are looked up: a member handed thousands of messages it has not read reads one
 * head, not thousands of messages.
 */
async function readAmong(folder, member, ids) {
  return readViews(folder, async (views) => {
    const listedUnread = new Set((await views.head(member)).unread);
    const read = new Set();
    for (const id of ids.filter((each) => !listedUnread.has(each))) {
      if ((await views.message(BoardId.parse(id), ['post', 'read'])).facts.read !== undefined) read.add(id);
    }
    return read;
  });
}

/**
 * @param {object} [reader] the member it is read for, where one asks: its read is refused where its
 *   head lists the message and the views link no post to it (`messageAsSeenBy`)
 * @returns {Promise<object | undefined>} the post the views hold under `id`
 */
async function readPost(folder, id, reader) {
  return (await readViews(folder, (views) => (reader === undefined ? views.message(id, ['post']) : views.messageAsSeenBy(reader, id, ['post'])))).post;
}

async function facts(folder, reader, id) {
  const grants = await readGrants(folder.grants);
  const message = await readViews(folder, (views) => views.messageAsSeenBy(reader, id));
  return isShownTo(grants, reader, message.post) ? message.facts : {};
}

async function show(folder, reader, id) {
  const post = await readPost(folder, id, reader);
  return messageShownTo(await readGrants(folder.grants), reader, post, id);
}

function taken(own, post, timing) {
  const { id } = post;
  const ack = async () => {
    const asked = { message: id, fact: ASKS.acknowledge, attempt: BoardId.fresh(timing.clock) };
    await writeRequest(own, requestFileName(asked), acknowledgeRequest(), timing);
  };
  return { message: handedMessage(post), ack };
}

async function posts(folder, reader, from, timing) {
  await tidyOutbox(folder, await ownFoldersOf(folder, reader), timing);
  refuseUnlessMayListPosts(reader, from, mayRead(await readGrants(folder.grants), reader, from));
  const sent = await readViews(folder, (views) => views.recordsAfter({ records: 'posts', of: 'sender', member: from }, 0, Infinity));
  return sent.map(({ record }) => record);
}
