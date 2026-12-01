import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { asPort } from '../adapter.mjs';
import { mayRead, refuseUnlessDefined, userOf } from '../grants.mjs';
import { BoardId, requireBoardId } from '../ids.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { parseArmedReceiver, serialiseArmedReceiver } from './armed-receiver.mjs';
import { boardFolder } from './board-folder.mjs';
import { clearStaleTemporaries, removeIfPresent, textIfPresent, unlessUnreadable, writeInBoard } from './files.mjs';
import { membersFolderRefusal } from './folder-owner.mjs';
import { isDecided, isSettled, isShownTo, messageShownTo, refuseUnlessRecipient, requestOrUndefined } from './forwarder.mjs';
import { hasLiveForwarder, readForwarderRecords } from './forwarder-record.mjs';
import { readGrants } from './grants-folder.mjs';
import { heartbeatFor, isPresent, parseHeartbeat, serialiseHeartbeat } from './heartbeat.mjs';
import { userIdsOf } from './os-users.mjs';
import { EMPTY_WAKE_RECORD, handedIds, handedTo, lastWakeOf, withRunStarted, withWake } from '../wake-record.mjs';
import { commitWakeRecord, readWakeRecord } from './wake-records.mjs';
import { readOutbox, writeIntoOutbox } from './outbox.mjs';
import { openRecordForReading, RecordUnavailable } from './record-store.mjs';
import { acknowledgeRequest, ASKS, postRequest, readRequest, requestFileName, serialiseRequest } from '../forwarder/requests.mjs';
import { DECISION_BOUND_MS, submitPost, submitRead } from '../forwarder/submission.mjs';

const POLL_MS = 20;

/** What a board whose forwarder has not yet made its record holds: nothing. */
const EMPTY_RECORD = Object.freeze({
  post: () => undefined,
  facts: () => ({}),
  addressed: () => undefined,
  view: () => ({ post: undefined, facts: {} }),
  refusal: () => undefined,
  postsFrom: () => [],
  unacknowledgedTo: () => [],
  unreadTo: () => [],
});

/**
 * The local board's port. Every answer is read from the board's record by key, which only the
 * forwarder writes. A member's post and read go to its outbox as requests, and resolve once the
 * record holds their outcome: the post's delivered fact or the read, or the refusal of this attempt;
 * a read also resolves, as queued, where the record cannot hold it yet.
 * Listening hands over the posts to the member in the order the record holds them, passing over
 * those whose acknowledgement the record holds or the member's outbox has asked for, and
 * acknowledging asks for it in the member's outbox, without waiting for the forwarder. Each command run
 * as a member, `post`, `take`, `markRead`, `heartbeat` and `posts`, first removes the requests in
 * that member's outbox whose outcome the record holds.
 *
 * The unread posts to a member are those whose read the record does not hold, less, for each
 * session, the ones the member's wake record says were handed to its current run. The wake record
 * is committed whole, a version at a time (`wake-records.mjs`); each change drops the messages
 * whose read the record holds.
 *
 * @param {string} root the board folder
 * @returns {import('../adapter.mjs').BoardPort} whose `post` refuses `no-board` at once, writing
 *   nothing, where the record does not already hold its outcome and no forwarder's record is live,
 *   and refuses `no-board` with the `id` to follow with `facts` where the forwarder has not decided
 *   within `DECISION_BOUND_MS`, leaving the request queued for it. `markRead` instead writes its
 *   request whether or not a forwarder is live, and resolves `{ recorded: false }` at once where none
 *   is, or where the forwarder has not decided within the bound, leaving the request queued. A
 *   command that needs an answer from the record, `take`, `facts` and `posts`, and finds it unavailable for
 *   longer than `DECISION_BOUND_MS`, as it is while it holds a decision a stopped forwarder left
 *   unfinished, refuses `no-board`, since only a running forwarder finishes it. A post, a read or
 *   an acknowledgement is refused `outbox-full`, writing nothing, where the member's outbox holds
 *   `MAX_OUTBOX_ENTRIES` entries or more.
 */
export function openLocalBoard(root) {
  const folder = boardFolder(root);
  return asPort({
    post: (message) => post(folder, message),
    take: (member, { timeout } = {}) => take(folder, member, timeout),
    markRead: (id, reader) => markRead(folder, id, reader),
    heartbeat: (member, ttl) => heartbeat(folder, member, ttl),
    facts: (reader, id) => facts(folder, reader, id),
    present: (member) => present(folder, member),
    posts: (reader, from) => posts(folder, reader, from),
    nextUnread: (member, { session, timeout, except = [] } = {}) => nextUnread(folder, member, requireSessionId(session), timeout, new Set(except.map(String))),
    startRun: async (member, session) => {
      await changeWakeRecord(folder, member, (record, read) => withRunStarted(record, requireSessionId(session), read));
    },
    commitWake: (member, { session, ids, at, follows }) => changeWakeRecord(folder, member, (record, read) => withWake(record, { session: requireSessionId(session), ids: ids.map((id) => BoardId.parse(String(id)).toString()), at, follows }, read)),
    show: (reader, id) => show(folder, reader, id),
    armReceiver: (member, receiver) => armReceiver(folder, member, receiver),
    armedReceiver: (member) => armedReceiver(folder, member),
    unreadCount: (member, session) => unreadCount(folder, member, requireSessionId(session)),
    lastWake: async (member) => lastWakeOf((await wakeRecordOf(folder, member)).record),
  });
}

async function post(folder, { from, to, text, replyTo }) {
  const asked = { message: BoardId.fresh() };
  await tidyOutbox(folder, from);
  refuseUnlessDefined(await readGrants(folder.grants), from);
  const view = await submitPost(requestsOf(folder, from, asked), asked, postRequest({ to, text, replyTo }));
  return { id: asked.message, thread: view.post.thread };
}

/**
 * Asks for the reader's read of a message (`submitRead`), once the record shows the read is one the
 * forwarder takes: of a message it holds, by its recipient. A record that cannot be read now leaves
 * that to the forwarder.
 *
 * @returns {Promise<{ recorded: boolean }>}
 * @throws {BoardRefusal} `unknown-message` and `not-granted` as the forwarder refuses them
 */
async function markRead(folder, id, reader) {
  await tidyOutbox(folder, reader);
  const asked = { message: id, fact: ASKS.read, attempt: BoardId.fresh() };
  const grants = await readGrants(folder.grants);
  const addressed = await pollRecord(folder, (record) => ({ post: record.addressed(id) }));
  if (addressed !== undefined) refuseUnlessRecipient(messageShownTo(grants, reader, addressed.post, id), reader, id);
  refuseUnlessDefined(grants, reader);
  return submitRead(requestsOf(folder, reader, asked), asked, readRequest());
}

/**
 * The member's outbox and the record, as the door `submission.mjs` submits a request through: a
 * request is a file in the outbox, removed once the record holds its outcome.
 */
function requestsOf(folder, member, asked) {
  return {
    held: () => pollRecord(folder, (record) => settledView(record, member, asked)),
    refusal: (name) => pollRecord(folder, (record) => record.refusal(member, name)),
    forwarderLive: () => forwarderLive(folder),
    write: async (name, request) => {
      const file = path.join(folder.outbox(member), name);
      await writeIntoOutbox({ root: folder.root, outbox: folder.outbox(member), name, text: serialiseRequest(request), member });
      return { remove: () => removeIfPresent(file) };
    },
    noForwarder: `no forwarder is running for ${folder.root}, so nothing was posted; start one with \`board forward --watch <ms>\``,
  };
}

function settledView(record, member, asked) {
  const view = record.view(asked.message);
  return isSettled(view, member, asked) ? view : undefined;
}

/** Clears the member's stale temporary files, and removes its outbox requests whose outcome the record holds. */
async function tidyOutbox(folder, member) {
  await clearStaleTemporaries([folder.outbox(member), folder.state(member)], Date.now());
  const { names } = await readOutbox(folder.outbox(member));
  if (names.length === 0) return;
  const decided = await pollRecord(folder, (record) => names.filter((name) => isDecided(record, { owner: member, name })));
  for (const name of decided ?? []) await removeIfPresent(path.join(folder.outbox(member), name));
}

async function forwarderLive(folder) {
  return hasLiveForwarder(await readForwarderRecords(folder.forwarders), Date.now());
}

async function take(folder, member, timeout) {
  await tidyOutbox(folder, member);
  const deadline = timeout === undefined ? Infinity : Date.now() + timeout;
  for (;;) {
    const next = await answerFromRecord(folder, (record) => firstUnacknowledged(folder, record, member));
    if (next !== undefined) return taken(folder, member, next);
    if (Date.now() >= deadline) return undefined;
    await sleep(Math.min(POLL_MS, deadline - Date.now()));
  }
}

/**
 * The first post to the member whose acknowledgement neither the record holds nor its outbox asks
 * for. The outbox is listed before the record is read: a request is tidied away only once the record
 * holds its outcome, so a request missing from the listing is one the record then answers.
 */
async function firstUnacknowledged(folder, record, member) {
  const asked = await askedBy(folder, member, ASKS.acknowledge);
  for (const candidate of record.unacknowledgedTo(member)) if (!asked.has(candidate.id.toString())) return candidate;
  return undefined;
}

/** The ids of the messages for which the member's outbox asks for the fact `fact`. */
async function askedBy(folder, member, fact) {
  const asked = new Set();
  for (const name of (await readOutbox(folder.outbox(member))).names) {
    const request = requestOrUndefined(name);
    if (request?.fact === fact) asked.add(request.message.toString());
  }
  return asked;
}

/**
 * Waits for the oldest post to the member whose read the record does not hold, that was not handed
 * to the current run of `session` and is not in `except`. The unread posts are taken from the
 * record whole, and the wake record is read once the record's read has ended, so a waiting
 * receiver holds the record no longer than any other command's read. A message read and dropped
 * from the wake record between the two can be given here; the receiver's check of the read once its
 * wake is committed is what keeps it from a run that has read it.
 */
async function nextUnread(folder, member, session, timeout, except) {
  const deadline = timeout === undefined ? Infinity : Date.now() + timeout;
  for (;;) {
    const next = (await waitingFor(folder, member, session, except))[0];
    if (next !== undefined) return messageOf(next);
    if (Date.now() >= deadline) return undefined;
    await sleep(Math.min(POLL_MS, deadline - Date.now()));
  }
}

async function unreadCount(folder, member, session) {
  return (await waitingFor(folder, member, session, new Set())).length;
}

/** The unread posts to the member, oldest first, that the run of `session` was not handed and `except` does not name. */
async function waitingFor(folder, member, session, except) {
  const unread = await answerFromRecord(folder, (record) => [...record.unreadTo(member)]);
  const handed = handedTo((await wakeRecordOf(folder, member)).record, session);
  return unread.filter(({ id }) => !handed.has(id.toString()) && !except.has(id.toString()));
}

/** The member's wake record, taken only from a state folder that is the member's. */
async function wakeRecordOf(folder, member) {
  const file = folder.wakes(member);
  if (!existsSync(file) || (await stateFolderRefusal(folder, member)) !== undefined) return { record: EMPTY_WAKE_RECORD, version: -1 };
  return readWakeRecord(file);
}

/**
 * Changes the member's wake record and commits it whole, reading it again and changing it again
 * where another of the member's receivers committed first.
 *
 * @param {(record: object, read: Set<string>) => object | undefined} change the record changed, given
 *   the ids it holds whose read the board's record holds; undefined refuses the change
 * @returns {Promise<boolean>} whether the change was committed
 */
async function changeWakeRecord(folder, member, change) {
  for (;;) {
    const { record, version } = await wakeRecordOf(folder, member);
    const held = handedIds(record);
    const read = await pollRecord(folder, (board) => held.filter((id) => board.facts(BoardId.parse(id)).read !== undefined));
    const changed = change(record, new Set(read ?? []));
    if (changed === undefined) return false;
    if (await commitWakeRecord({ root: folder.root, file: folder.wakes(member) }, version, changed)) return true;
  }
}

function messageOf({ id, from, thread, text }) {
  return { id, from, thread, text };
}

async function facts(folder, reader, id) {
  const grants = await readGrants(folder.grants);
  return answerFromRecord(folder, (record) => (isShownTo(grants, reader, record.addressed(id)) ? record.facts(id) : {}));
}

async function show(folder, reader, id) {
  const post = await answerFromRecord(folder, (record) => record.post(id));
  return messageShownTo(await readGrants(folder.grants), reader, post, id);
}

function taken(folder, member, { id, from, thread, text }) {
  const ack = async () => {
    const asked = { message: id, fact: ASKS.acknowledge, attempt: BoardId.fresh() };
    await requestsOf(folder, member, asked).write(requestFileName(asked), acknowledgeRequest());
  };
  return { message: messageOf({ id, from, thread, text }), ack };
}

async function heartbeat(folder, member, ttl) {
  await tidyOutbox(folder, member);
  const beat = heartbeatFor(Date.now(), ttl);
  await writeInBoard(folder.root, folder.heartbeat(member), serialiseHeartbeat(beat));
  return { until: beat.until };
}

/**
 * A member is present while its heartbeat has not lapsed, counting a heartbeat only from a state
 * folder that is the member's, and only one that can be read.
 */
async function present(folder, member) {
  const text = await membersStateText(folder, member, folder.heartbeat(member));
  return text !== undefined && isPresent(parseHeartbeat(text), Date.now());
}

/**
 * Arms a receiver by replacing the member's armed-receiver file whole, so the file system's renames
 * order receivers armed at once and every reader after sees the one renamed last.
 */
async function armReceiver(folder, member, receiver) {
  await writeInBoard(folder.root, folder.receiver(member), serialiseArmedReceiver(requireBoardId(receiver)));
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
  const grants = await readGrants(folder.grants);
  const user = userOf(grants, member);
  const uid = (await stat(folder.state(member))).uid;
  return membersFolderRefusal({ grants, userIds: userIdsOf(user === undefined ? [] : [user]), member, uid, what: 'the state folder' });
}

async function posts(folder, reader, from) {
  await tidyOutbox(folder, reader);
  if (!mayRead(await readGrants(folder.grants), reader, from)) throw new BoardRefusal('not-granted', `${reader} may not read the posts of ${from}`);
  return answerFromRecord(folder, (record) => record.postsFrom(from));
}

/**
 * @returns {Promise<T | undefined>} the query's answer from the record as it is now; undefined where
 *   the record is not available now
 * @template T
 */
async function pollRecord(folder, query) {
  try {
    return await readRecord(folder, query);
  } catch (error) {
    if (error instanceof RecordUnavailable) return undefined;
    throw error;
  }
}

/**
 * @returns {Promise<T>} the query's answer, waiting up to `DECISION_BOUND_MS` while the record is not available
 * @throws {BoardRefusal} `no-board` where it stays unavailable that long
 * @template T
 */
async function answerFromRecord(folder, query) {
  const deadline = Date.now() + DECISION_BOUND_MS;
  for (;;) {
    try {
      return await readRecord(folder, query);
    } catch (error) {
      if (!(error instanceof RecordUnavailable)) throw error;
      if (Date.now() >= deadline) throw new BoardRefusal('no-board', `${error.message}; a running forwarder finishes what a stopped one left`);
    }
    await sleep(POLL_MS);
  }
}

async function readRecord(folder, query) {
  const record = openRecordForReading(folder.record);
  if (record === undefined) return query(EMPTY_RECORD);
  try {
    return await query(record);
  } finally {
    record.close();
  }
}
