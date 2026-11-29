import { stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { asPort } from '../adapter.mjs';
import { mayRead, mayShow, refuseUnlessDefined, userOf } from '../grants.mjs';
import { BoardId, requireBoardId } from '../ids.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { parseArmedReceiver, serialiseArmedReceiver } from './armed-receiver.mjs';
import { boardFolder } from './board-folder.mjs';
import { clearStaleTemporaries, removeIfPresent, textIfPresent, unlessUnreadable, writeInBoard } from './files.mjs';
import { membersFolderRefusal } from './folder-owner.mjs';
import { isDecided, isSettled, refuseUnlessRecipient } from './forwarder.mjs';
import { hasLiveForwarder, readForwarderRecords } from './forwarder-record.mjs';
import { readGrants } from './grants-folder.mjs';
import { isHandedTo, messagesHandedOver, recordHandOver, removeHandOversOfRead, startRun } from './hand-overs.mjs';
import { heartbeatFor, isPresent, parseHeartbeat, serialiseHeartbeat } from './heartbeat.mjs';
import { userIdsOf } from './os-users.mjs';
import { readOutbox, writeIntoOutbox } from './outbox.mjs';
import { openRecordForReading, RecordUnavailable } from './record-store.mjs';
import { acknowledgeRequest, ASKS, parseRequestFileName, postRequest, readRequest, requestFileName, serialiseRequest } from './requests.mjs';

/** How long a request waits for the forwarder to decide it before the post is reported queued. */
export const DECISION_BOUND_MS = 5000;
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
 * session, the ones the member's record of hand-overs says were handed to its current run
 * (`hand-overs.mjs`). A message's hand-overs are removed by arming, once the record holds its
 * read; starting a run removes the session's own.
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
    facts: (id) => answerFromRecord(folder, (record) => record.facts(id)),
    present: (member) => present(folder, member),
    posts: (reader, from) => posts(folder, reader, from),
    nextUnread: (member, { session, timeout } = {}) => nextUnread(folder, member, requireSessionId(session), timeout),
    startRun: (member, session) => startRun(folder.handOvers(member), requireSessionId(session)),
    recordHandOver: (member, session, id) => recordHandOver({ root: folder.root, folder: folder.handOvers(member) }, requireSessionId(session), requireBoardId(id)),
    show: (reader, id) => show(folder, reader, id),
    armReceiver: (member, receiver) => armReceiver(folder, member, receiver),
    armedReceiver: (member) => armedReceiver(folder, member),
  });
}

async function post(folder, { from, to, text, replyTo }) {
  const id = BoardId.fresh();
  await tidyOutbox(folder, from);
  const view = await submit(folder, from, { message: id }, postRequest({ to, text, replyTo }));
  return { id, thread: view.post.thread };
}

/**
 * Asks for the reader's read of a message, writing the request even where no forwarder is running,
 * once the record shows the read is one the forwarder takes: of a message it holds, by its
 * recipient. A record that cannot be read now leaves that to the forwarder.
 *
 * @returns {Promise<{ recorded: boolean }>} whether the record holds the read, or the request waits
 *   for a forwarder to record it
 * @throws {BoardRefusal} `unknown-message` and `not-granted` as the forwarder refuses them
 */
async function markRead(folder, id, reader) {
  await tidyOutbox(folder, reader);
  const asked = { message: id, fact: ASKS.read, attempt: BoardId.fresh() };
  const known = await pollRecord(folder, (record) => ({ view: record.view(id), addressed: record.addressed(id) }));
  if (known !== undefined && isSettled(known.view, reader, asked)) return { recorded: true };
  if (known !== undefined) refuseUnlessRecipient(known.addressed, reader, id);
  refuseUnlessDefined(await readGrants(folder.grants), reader);
  const written = await writeRequest(folder, reader, asked, readRequest());
  if (!(await forwarderLive(folder))) return { recorded: false };
  if ((await decisionOn(folder, reader, asked, written)) === undefined) return { recorded: false };
  return { recorded: true };
}

/**
 * Settles a member's request: at once, writing nothing, where the record already holds what it asks
 * for; otherwise by writing it to the member's outbox and waiting until the record holds its outcome.
 * A settled or refused request is removed; an undecided one stays queued. Since the forwarder looks
 * only in the outboxes of members the grants define, a request is refused at once, writing nothing,
 * where the grants cannot be read or do not define its writer.
 *
 * @returns {Promise<import('./forwarder.mjs').MessageView>} the view of its message that settles it
 * @throws {BoardRefusal} `bad-grants` for grants that cannot be read; `not-granted` for a writer they
 *   do not define; `outbox-full` where the writer's outbox has no room (`writeIntoOutbox`); and as
 *   `openLocalBoard` says
 */
async function submit(folder, writer, asked, request) {
  const settled = await pollRecord(folder, (record) => settledView(record, writer, asked));
  if (settled !== undefined) return settled;
  refuseUnlessDefined(await readGrants(folder.grants), writer);
  await refuseUnlessForwarderLive(folder);
  const view = await decisionOn(folder, writer, asked, await writeRequest(folder, writer, asked, request));
  if (view === undefined) throw queued(asked.message);
  return view;
}

/**
 * Waits up to `DECISION_BOUND_MS` for the record to decide a written request, removing it once decided.
 *
 * @returns {Promise<import('./forwarder.mjs').MessageView | undefined>} the view that settles it, or
 *   undefined where it is still queued at the bound
 * @throws {BoardRefusal} the refusal the record holds for it
 */
async function decisionOn(folder, writer, asked, { name, file }) {
  const deadline = Date.now() + DECISION_BOUND_MS;
  for (;;) {
    const outcome = await pollRecord(folder, (record) => outcomeOf(record, writer, asked, name));
    if (outcome !== undefined) {
      await removeIfPresent(file);
      if (outcome.refusal !== undefined) throw outcome.refusal;
      return outcome.view;
    }
    if (Date.now() >= deadline) return undefined;
    await sleep(POLL_MS);
  }
}

/** Writes a request into the member's outbox, where the outbox has room for it. */
async function writeRequest(folder, member, asked, request) {
  const name = requestFileName(asked);
  const file = path.join(folder.outbox(member), name);
  await writeIntoOutbox({ root: folder.root, outbox: folder.outbox(member), name, text: serialiseRequest(request), member });
  return { name, file };
}

function settledView(record, member, asked) {
  const view = record.view(asked.message);
  return isSettled(view, member, asked) ? view : undefined;
}

function outcomeOf(record, member, asked, name) {
  const view = settledView(record, member, asked);
  if (view !== undefined) return { view };
  const refusal = record.refusal(member, name);
  return refusal === undefined ? undefined : { refusal };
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

async function refuseUnlessForwarderLive(folder) {
  if (!(await forwarderLive(folder))) {
    throw new BoardRefusal('no-board', `no forwarder is running for ${folder.root}, so nothing was posted; start one with \`board forward --watch <ms>\``);
  }
}

function queued(follow) {
  const why = `the forwarder did not take the request within ${DECISION_BOUND_MS} ms; it stays queued and is delivered when the forwarder catches up; follow it with \`board facts ${follow}\``;
  return new BoardRefusal('no-board', why, { id: follow.toString() });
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
    const request = requestNameOrUndefined(name);
    if (request?.fact === fact) asked.add(request.message.toString());
  }
  return asked;
}

function requestNameOrUndefined(name) {
  try {
    return parseRequestFileName(name);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

/** Waits for the oldest post to the member whose read the record does not hold and that was not handed to the current run of `session`. */
async function nextUnread(folder, member, session, timeout) {
  const deadline = timeout === undefined ? Infinity : Date.now() + timeout;
  for (;;) {
    const next = await answerFromRecord(folder, (record) => firstNotHandedTo(record.unreadTo(member), folder.handOvers(member), session));
    if (next !== undefined) return messageOf(next);
    if (Date.now() >= deadline) return undefined;
    await sleep(Math.min(POLL_MS, deadline - Date.now()));
  }
}

/**
 * Runs inside the record's read, while `posts` is read lazily from it, so the forwarder cannot
 * commit a read, and an arm cannot then remove that message's hand-over records, between seeing a
 * post unread and checking its record. Reading the posts up front, or a record whose readers do not
 * hold off its writer, would let a run be handed a message it has already read.
 */
async function firstNotHandedTo(posts, handOvers, session) {
  for (const post of posts) if (!(await isHandedTo(handOvers, session, post.id))) return post;
  return undefined;
}

function messageOf({ id, from, thread, text }) {
  return { id, from, thread, text };
}

async function show(folder, reader, id) {
  const post = await answerFromRecord(folder, (record) => record.post(id));
  if (post === undefined) throw new BoardRefusal('unknown-message', `the board holds no message ${id}`);
  if (!mayShow(await readGrants(folder.grants), reader, post)) throw new BoardRefusal('not-granted', `${reader} may not read the message ${id}`);
  return post;
}

function taken(folder, member, { id, from, thread, text }) {
  const asked = () => ({ message: id, fact: ASKS.acknowledge, attempt: BoardId.fresh() });
  const ack = async () => {
    await writeRequest(folder, member, asked(), acknowledgeRequest());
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
  const handOvers = folder.handOvers(member);
  const handedOver = await messagesHandedOver(handOvers);
  const read = await pollRecord(folder, (record) => handedOver.filter((id) => record.facts(BoardId.parse(id)).read !== undefined));
  if (read !== undefined) await removeHandOversOfRead(handOvers, read);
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
