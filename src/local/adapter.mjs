import { stat } from 'node:fs/promises';
import path from 'node:path';
import { asPort } from '../adapter.mjs';
import { mayRead, refuseUnlessDefined } from '../grants.mjs';
import { BoardId, requireBoardId } from '../ids.mjs';
import { handedMessage } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { parseArmedReceiver, serialiseArmedReceiver } from './armed-receiver.mjs';
import { boardFolder } from './board-folder.mjs';
import { textIfPresent, unlessUnreadable } from './files.mjs';
import { clearStaleInOwnFolders, ownFoldersOf, removeInOwnFolder, trustOf, writeInOwnFolder } from './board-folders.mjs';
import { membersFolderRefusal } from './folder-owner.mjs';
import { isDecided, isSettled, isShownTo, messageShownTo, refuseUnlessRecipient, requestOrUndefined } from './forwarder.mjs';
import { forwarderStarter } from './forwarder-starter.mjs';
import { readGrants } from './grants-folder.mjs';
import { heartbeatFor, isPresent, parseHeartbeat, serialiseHeartbeat } from './heartbeat.mjs';
import { handedIds, handedTo, lastWakeOf, withRunStarted, withWake } from '../wake-record.mjs';
import { commitWakeRecord, readWakeRecord } from './wake-records.mjs';
import { readOutbox, writeIntoOutbox } from './outbox.mjs';
import { answerFromRecord, pollRecord } from './record-reads.mjs';
import { grantedToPost, readRecords } from './history.mjs';
import { leaseSlice } from '../forwarder/liveness.mjs';
import { acknowledgeRequest, ASKS, parseRequest, postRequest, readRequest, requestFileName, serialiseRequest } from '../forwarder/requests.mjs';
import { answerOfPost, submitPost, submitRead } from '../forwarder/submission.mjs';

const POLL_MS = 20;
/** How long a submission tries to reach the board again after a failure: a board in a folder is there or it is not. */
const NO_RETRY_MS = 0;
/**
 * How many of a member's unread posts one read of the record takes, so a read holds the record for
 * a time that does not grow with the member's backlog, so the forwarder's write waits for no more than
 * one page's read.
 */
const UNREAD_PAGE = 500;

/**
 * The local board's port. Every answer is read from the board's record by key, which only the
 * forwarder writes. A member's post and read go to its outbox as requests, and resolve once the
 * record holds their outcome: the post's delivered fact or the read, or the refusal of this attempt;
 * a read also resolves, as queued, where the board has no forwarder to record it.
 * Listening hands over the posts to the member in the order the record holds them, passing over
 * those whose acknowledgement the record holds or the member's outbox has asked for, and
 * acknowledging asks for it in the member's outbox, without waiting for the forwarder. Each command run
 * as a member, `post`, `take`, `markRead`, `heartbeat` and `posts`, first removes the requests in
 * that member's outbox whose outcome the record holds.
 *
 * Every operation that makes, writes or removes anything in a member's folders, or opens its wake
 * record, `post`, `take`, `markRead`, `heartbeat`, `posts`, `armReceiver`, `startRun`, `commitWake`,
 * `nextUnread`, `unreadCount` and `lastWake`, first asks the board's rule for them (`ownFoldersOf`)
 * and refuses `not-granted` or `bad-grants`, before anything in them is touched, for a user the rule
 * does not allow.
 *
 * The unread posts to a member are those whose read the record does not hold, less, for each
 * session, the ones the member's wake record says were handed to its current run. The wake record
 * is committed whole, a version at a time (`wake-records.mjs`); each change drops the messages
 * whose read the record holds.
 *
 * The board asks its starter (`forwarderStarter`) for a forwarder as a command opens it, at its
 * first operation, which waits for the answer, and again in each wait that lasts only while the
 * board has a forwarder: a post's or a read's for the forwarder's decision, and a query's for a
 * decision a stopped forwarder left unfinished. So a wait ends unanswered only where no forwarder
 * could be had.
 *
 * @param {string} root the board folder
 * @param {import('../timing.mjs').Timing} timing the clock the port reads, and the length of the
 *   staleness of a temporary file
 * @param {{ running: string, env: Record<string, string | undefined> }} context the file of the
 *   command that is running, whose folder holds the `board` entry a forwarder is started from, and the
 *   environment the forwarder is started with
 * @returns {import('../adapter.mjs').BoardPort} whose `post` and `markRead` write their request and wait for
 *   the forwarder's decision for as long as the board has a forwarder (`submission.mjs`): `post`
 *   resolves `{ id, thread }` once the record holds it, or `{ id, queued: 'no-forwarder' }` where no
 *   forwarder could be had, leaving the request for the next to decide, and refuses
 *   `id-reused` for an id the record holds for a different post; `markRead` resolves `{ recorded: true }`,
 *   or `{ recorded: false, queued }` with the same reasons. A command that needs an answer from the
 *   record, `take`, `facts`, `show` and `posts`, waits for it while another connection holds it, however
 *   long; where it holds a decision a stopped forwarder left unfinished it waits only while the
 *   board has a forwarder, and otherwise refuses `no-board`, since only a running forwarder
 *   finishes it (a receiver's look, `nextUnread` and `unreadCount`, finds nothing yet instead). A
 *   post, a read or an acknowledgement is refused `outbox-full`, writing nothing, where the member's
 *   outbox holds `MAX_OUTBOX_ENTRIES` entries or more.
 */
export function openLocalBoard(root, timing, { running, env }) {
  const folder = boardFolder(root);
  const starter = forwarderStarter(root, { timing, running, env });
  const timingAndStarter = { timing, starter };
  return asPort(afterOpening(starter, {
    post: (message) => post(folder, message, timingAndStarter),
    take: (member, { timeout } = {}) => take(folder, member, timeout, timingAndStarter),
    markRead: (id, reader) => markRead(folder, id, reader, timingAndStarter),
    heartbeat: (member, ttl) => heartbeat(folder, member, ttl, timing),
    facts: (reader, id) => facts(folder, reader, id, timingAndStarter),
    present: (member) => present(folder, member, timing),
    posts: (reader, from) => posts(folder, reader, from, timingAndStarter),
    nextUnread: (member, { session, timeout, except = [] } = {}) => nextUnread(folder, member, requireSessionId(session), timeout, new Set(except.map(String)), timingAndStarter),
    startRun: async (member, session) => {
      await changeWakeRecord(folder, member, (record, read) => withRunStarted(record, requireSessionId(session), read), timing);
    },
    commitWake: (member, { session, ids, at, follows }) => changeWakeRecord(folder, member, (record, read) => withWake(record, { session: requireSessionId(session), ids: ids.map((id) => BoardId.parse(String(id)).toString()), at, follows }, read), timing),
    show: (reader, id) => show(folder, reader, id, timingAndStarter),
    armReceiver: (member, receiver) => armReceiver(folder, member, receiver, timing.clock.now),
    armedReceiver: (member) => armedReceiver(folder, member),
    unreadCount: (member, session) => unreadCount(folder, member, requireSessionId(session), timingAndStarter),
    lastWake: async (member) => lastWakeOf((await readWakeRecord(await ownFoldersOf(folder, member), { clock: timing.clock })).record),
    records: (reader, { after } = {}) => readRecords(folder, reader, after, timingAndStarter),
    mayPost: (member) => grantedToPost(folder, member),
  }));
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

async function post(folder, { from, to, text, replyTo, id }, { timing, starter }) {
  const asked = { message: id ?? BoardId.fresh(timing.clock) };
  const own = await ownFoldersOf(folder, from);
  await tidyOutbox(folder, own, timing);
  const grants = await readGrants(folder.grants);
  refuseUnlessDefined(grants, from);
  const held = () => pollRecord(folder, (record) => shownPost(grants, from, record.post(asked.message)));
  const settled = await submitPost(requestsOf(folder, own, held, { timing, starter }), asked, postRequest({ to, text, replyTo }), { from, clock: timing.clock, forwarderAskedEvery: leaseSlice(timing.leases.forwarder), reachWithin: NO_RETRY_MS });
  return answerOfPost(asked.message, settled);
}

/**
 * Asks for the reader's read of a message (`submitRead`), once the record shows the read is one the
 * forwarder takes: of a message it holds, by its recipient. A record that cannot be read now leaves
 * that to the forwarder.
 *
 * @returns {Promise<{ recorded: boolean }>}
 * @throws {BoardRefusal} `unknown-message` and `not-granted` as the forwarder refuses them
 */
async function markRead(folder, id, reader, { timing, starter }) {
  const own = await ownFoldersOf(folder, reader);
  await tidyOutbox(folder, own, timing);
  const asked = { message: id, fact: ASKS.read, attempt: BoardId.fresh(timing.clock) };
  const grants = await readGrants(folder.grants);
  const addressed = await pollRecord(folder, (record) => ({ post: record.addressed(id) }));
  if (addressed !== undefined) refuseUnlessRecipient(messageShownTo(grants, reader, addressed.post, id), reader, id);
  refuseUnlessDefined(grants, reader);
  const held = () => pollRecord(folder, (record) => settledView(record, reader, asked));
  return submitRead(requestsOf(folder, own, held, { timing, starter }), asked, readRequest(), { clock: timing.clock, forwarderAskedEvery: leaseSlice(timing.leases.forwarder), reachWithin: NO_RETRY_MS });
}

/**
 * The member's outbox and the record, as the door `submission.mjs` submits a request through: a
 * request is a file in the outbox, removed once the record holds its outcome. Whether the board has
 * a forwarder is its starter's answer.
 */
function requestsOf(folder, own, held, { timing, starter }) {
  return {
    held,
    refusal: (name) => pollRecord(folder, (record) => record.refusal(own.member, name)),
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

function settledView(record, member, asked) {
  const view = record.view(asked.message);
  return isSettled(view, member, asked) ? view : undefined;
}

/** Clears the member's stale temporary files, and removes its outbox requests whose outcome the record holds. */
async function tidyOutbox(folder, own, { clock, leases }) {
  await clearStaleInOwnFolders(own, clock.now(), leases.staleWrite);
  const { names } = await readOutbox(own.outbox);
  if (names.length === 0) return;
  const decided = await pollRecord(folder, (record) => names.filter((name) => isDecided(record, { owner: own.member, name })));
  for (const name of decided ?? []) await removeInOwnFolder(own, path.join(own.outbox, name));
}

async function take(folder, member, timeout, timingAndStarter) {
  const own = await ownFoldersOf(folder, member);
  const { timing } = timingAndStarter;
  await tidyOutbox(folder, own, timing);
  const { clock } = timing;
  const deadline = timeout === undefined ? Infinity : clock.now() + timeout;
  for (;;) {
    const next = await answerFromRecord(folder, (record) => firstUnacknowledged(own, record), timingAndStarter);
    if (next !== undefined) return taken(own, next, timing);
    if (clock.now() >= deadline) return undefined;
    await clock.sleep(Math.min(POLL_MS, deadline - clock.now()));
  }
}

/**
 * The first post to the member whose acknowledgement neither the record holds nor its outbox asks
 * for. The outbox is listed before the record is read: a request is tidied away only once the record
 * holds its outcome, so a request missing from the listing is one the record then answers.
 */
async function firstUnacknowledged(own, record) {
  const asked = await askedBy(own.outbox, ASKS.acknowledge);
  for (const candidate of record.unacknowledgedTo(own.member)) if (!asked.has(candidate.id.toString())) return candidate;
  return undefined;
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
 * Waits for the oldest post to the member whose read the record does not hold, that was not handed
 * to the current run of `session` and is not in `except`. The unread posts are taken from the record
 * a page at a time, and the wake record is read once they all have been, so a waiting receiver holds
 * the record no longer than one page's read, whatever the member's backlog. A message read and
 * dropped from the wake record between the two can be given here; the receiver's check of the read
 * once its wake is committed is what keeps it from a run that has read it.
 */
async function nextUnread(folder, member, session, timeout, except, timingAndStarter) {
  const own = await ownFoldersOf(folder, member);
  const { clock } = timingAndStarter.timing;
  const deadline = timeout === undefined ? Infinity : clock.now() + timeout;
  for (;;) {
    const [next] = await waitingFor(folder, own, session, except, timingAndStarter);
    const post = next === undefined ? undefined : await answerFromRecord(folder, (record) => record.post(BoardId.parse(next)), { ...timingAndStarter, orElse: () => undefined });
    if (post !== undefined) return handedMessage(post);
    if (clock.now() >= deadline) return undefined;
    await clock.sleep(Math.min(POLL_MS, deadline - clock.now()));
  }
}

async function unreadCount(folder, member, session, timingAndStarter) {
  return (await waitingFor(folder, await ownFoldersOf(folder, member), session, new Set(), timingAndStarter)).length;
}

/** The ids of the unread posts to the member, oldest first, that the run of `session` was not handed and `except` does not name. */
async function waitingFor(folder, own, session, except, timingAndStarter) {
  const unread = await unreadIdsTo(folder, own.member, timingAndStarter);
  const handed = handedTo((await readWakeRecord(own, { clock: timingAndStarter.timing.clock })).record, session);
  return unread.filter((id) => !handed.has(id) && !except.has(id));
}

/** The ids of the posts to the member whose read the record does not hold, oldest first, each page of them from a read of its own. */
async function unreadIdsTo(folder, member, timingAndStarter) {
  const ids = [];
  for (let after = 0; ;) {
    const page = await answerFromRecord(folder, (record) => record.unreadAfter(member, after, UNREAD_PAGE), { ...timingAndStarter, orElse: () => [] });
    ids.push(...page.map(({ id }) => id));
    if (page.length < UNREAD_PAGE) return ids;
    after = page.at(-1).seq;
  }
}

/**
 * Changes the member's wake record and commits it whole, reading it again and changing it again
 * where another of the member's receivers committed first.
 *
 * @param {(record: object, read: Set<string>) => object | undefined} change the record changed, given
 *   the ids it holds whose read the board's record holds; undefined refuses the change
 * @returns {Promise<boolean>} whether the change was committed
 */
async function changeWakeRecord(folder, member, change, timing) {
  const own = await ownFoldersOf(folder, member);
  for (;;) {
    const { record, version } = await readWakeRecord(own, { clock: timing.clock });
    const held = handedIds(record);
    const read = await pollRecord(folder, (board) => held.filter((id) => board.facts(BoardId.parse(id)).read !== undefined));
    const changed = change(record, new Set(read ?? []));
    if (changed === undefined) return false;
    if (await commitWakeRecord(own, version, changed, { clock: timing.clock })) return true;
  }
}

async function facts(folder, reader, id, timingAndStarter) {
  const grants = await readGrants(folder.grants);
  return answerFromRecord(folder, (record) => (isShownTo(grants, reader, record.addressed(id)) ? record.facts(id) : {}), timingAndStarter);
}

async function show(folder, reader, id, timingAndStarter) {
  const post = await answerFromRecord(folder, (record) => record.post(id), timingAndStarter);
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

async function heartbeat(folder, member, ttl, timing) {
  const own = await ownFoldersOf(folder, member);
  await tidyOutbox(folder, own, timing);
  const beat = heartbeatFor(timing.clock.now(), ttl);
  await writeInOwnFolder(own, own.heartbeat, serialiseHeartbeat(beat), timing.clock.now);
  return { until: beat.until };
}

/**
 * A member is present while its heartbeat has not lapsed, counting a heartbeat only from a state
 * folder that is the member's, and only one that can be read.
 */
async function present(folder, member, { clock }) {
  const text = await membersStateText(folder, member, folder.heartbeat(member));
  return text !== undefined && isPresent(parseHeartbeat(text), clock.now());
}

/**
 * Arms a receiver by replacing the member's armed-receiver file whole, so the file system's renames
 * order receivers armed at once and every reader after sees the one renamed last.
 */
async function armReceiver(folder, member, receiver, now) {
  const own = await ownFoldersOf(folder, member);
  await writeInOwnFolder(own, own.receiver, serialiseArmedReceiver(requireBoardId(receiver)), now);
}

/**
 * The member's armed receiver, taken only from a state folder that is the member's.
 *
 * @throws {BoardRefusal} `not-granted` where the folder holding it is not the member's, as
 *   `membersFolderRefusal` judges it; `bad-record` for a file the board did not write
 */
async function armedReceiver(folder, member) {
  const text = await unlessUnreadable(() => textIfPresent(folder.receiver(member)), undefined);
  if (text === undefined) return undefined;
  const refusal = await stateFolderRefusal(folder, member);
  if (refusal !== undefined) throw refusal;
  return parseArmedReceiver(text);
}

/**
 * @returns {Promise<string | undefined>} the text of a file in the member's state folder, where it
 *   can be read and the folder is the member's; undefined otherwise
 */
async function membersStateText(folder, member, file) {
  const text = await unlessUnreadable(() => textIfPresent(file), undefined);
  if (text === undefined) return undefined;
  return (await stateFolderRefusal(folder, member)) === undefined ? text : undefined;
}

/** @returns {Promise<BoardRefusal | undefined>} why the member's state folder is not the member's, or undefined where it is */
async function stateFolderRefusal(folder, member) {
  const uid = (await stat(folder.state(member))).uid;
  return membersFolderRefusal({ ...(await trustOf(folder.root, member)), member, uid, what: 'the state folder' });
}

async function posts(folder, reader, from, timingAndStarter) {
  await tidyOutbox(folder, await ownFoldersOf(folder, reader), timingAndStarter.timing);
  if (!mayRead(await readGrants(folder.grants), reader, from)) throw new BoardRefusal('not-granted', `${reader} may not read the posts of ${from}`);
  return answerFromRecord(folder, (record) => record.postsFrom(from), timingAndStarter);
}
