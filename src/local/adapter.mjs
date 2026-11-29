import { stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { asPort } from '../adapter.mjs';
import { mayRead, refuseUnlessDefined, userOf } from '../grants.mjs';
import { BoardId } from '../ids.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { boardFolder } from './board-folder.mjs';
import { clearStaleTemporaries, removeIfPresent, textIfPresent, unlessUnreadable, writeInBoard } from './files.mjs';
import { isMembersFolder } from './folder-owner.mjs';
import { isDecided, isSettled } from './forwarder.mjs';
import { hasLiveForwarder, readForwarderRecords } from './forwarder-record.mjs';
import { readGrants } from './grants-folder.mjs';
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
  view: () => ({ post: undefined, facts: {} }),
  refusal: () => undefined,
  postsFrom: () => [],
  unacknowledgedTo: () => [],
});

/**
 * The local board's port. Every answer is read from the board's record by key, which only the
 * forwarder writes. A member's post and read go to its outbox as requests, and resolve once the
 * record holds their outcome: the post's delivered fact or the read, or the refusal of this attempt.
 * Listening hands over the posts to the member in the order the record holds them, passing over
 * those whose acknowledgement the record holds or the member's outbox has asked for, and
 * acknowledging asks for it in the member's outbox, without waiting for the forwarder. Each command run
 * as a member, `post`, `take`, `markRead`, `heartbeat` and `posts`, first removes the requests in
 * that member's outbox whose outcome the record holds.
 *
 * @param {string} root the board folder
 * @returns {import('../adapter.mjs').BoardPort} whose `post` and `markRead` refuse `no-board` at
 *   once, writing nothing, where the record does not already hold their outcome and no forwarder's
 *   record is live; and refuse `no-board` with the `id` to follow with `facts` where the forwarder
 *   has not decided within `DECISION_BOUND_MS`, leaving the request queued for it. A command that
 *   needs an answer from the record, `take`, `facts` and `posts`, and finds it unavailable for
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
  });
}

async function post(folder, { from, to, text, replyTo }) {
  const id = BoardId.fresh();
  await tidyOutbox(folder, from);
  const view = await submit(folder, from, { message: id }, postRequest({ to, text, replyTo }));
  return { id, thread: view.post.thread };
}

async function markRead(folder, id, reader) {
  await tidyOutbox(folder, reader);
  await submit(folder, reader, { message: id, fact: ASKS.read, attempt: BoardId.fresh() }, readRequest());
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
  const { name, file } = await writeRequest(folder, writer, asked, request);
  const deadline = Date.now() + DECISION_BOUND_MS;
  for (;;) {
    const outcome = await pollRecord(folder, (record) => outcomeOf(record, writer, asked, name));
    if (outcome !== undefined) {
      await removeIfPresent(file);
      if (outcome.refusal !== undefined) throw outcome.refusal;
      return outcome.view;
    }
    if (Date.now() >= deadline) throw queued(asked.message);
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

async function refuseUnlessForwarderLive(folder) {
  if (!hasLiveForwarder(await readForwarderRecords(folder.forwarders), Date.now())) {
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
  const asked = await acknowledgementsAskedBy(folder, member);
  for (const candidate of record.unacknowledgedTo(member)) if (!asked.has(candidate.id.toString())) return candidate;
  return undefined;
}

/** The ids of the messages whose acknowledgement the member's outbox asks for. */
async function acknowledgementsAskedBy(folder, member) {
  const asked = new Set();
  for (const name of (await readOutbox(folder.outbox(member))).names) {
    const request = requestNameOrUndefined(name);
    if (request?.fact === ASKS.acknowledge) asked.add(request.message.toString());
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

function taken(folder, member, { id, from, thread, text }) {
  const asked = () => ({ message: id, fact: ASKS.acknowledge, attempt: BoardId.fresh() });
  const ack = async () => {
    await writeRequest(folder, member, asked(), acknowledgeRequest());
  };
  return { message: { id, from, thread, text }, ack };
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
  const text = await unlessUnreadable(() => textIfPresent(folder.heartbeat(member)), undefined);
  if (text === undefined) return false;
  const grants = await readGrants(folder.grants);
  const user = userOf(grants, member);
  const owned = isMembersFolder({ grants, userIds: userIdsOf(user === undefined ? [] : [user]), member, uid: (await stat(folder.state(member))).uid });
  return owned && isPresent(parseHeartbeat(text), Date.now());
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
