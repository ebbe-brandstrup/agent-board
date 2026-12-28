import { refuseUnlessTaken } from '../addressing.mjs';
import { refuseUnlessAttached } from '../attachments.mjs';
import { areReadWhole, filesOf, mayPost, mayRecord, refuseUnlessDefined, stampFor, successorOf } from '../grants.mjs';
import { newFact, newPost } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { currentThread } from '../threads.mjs';
import { isUnanswered } from './faults-said.mjs';
import { isShownTo, refuseMarkUnlessRecipient } from './message-shown.mjs';
import { ASKS, parseRequest, parseRequestFileName } from './requests.mjs';
import { givenPost, idReused, samePost } from './same-post.mjs';
import { checkIsInThread, checkMove, recordsInTheLog, refuseUnlessMayJoin } from './thread-decisions.mjs';

/**
 * Each kind of outbox request, as one row:
 * - `asks`: what its file's name says it asks the board to hold about its message; none for a post.
 * - `isSettled`: whether the board already holds what it asks for, for the member whose outbox holds it.
 * - `check`: the refusals it gets from its outbox's owner, judged without a time.
 * - `decide`: the decision it gets from its outbox's owner once `check` has passed, at a time.
 * - `name`: the name of its kind, which its file's text states.
 * - `bodied`: whether its file's text holds fields the decision needs; a request without is its
 *   file's name alone, decided without its text.
 * - `awaited`: whether its writer waits for its outcome. A request nobody waits on is never refused,
 *   since no one would hear of it: what would refuse it leaves it in its outbox for a later pass.
 * - `isOfAThread`: whether the message it names is a thread's first post, standing for the thread.
 */
const KINDS = {
  post: { name: 'post', bodied: true, asks: ASKS.post, isSettled: isPostSettled, check: checkPost, decide: decidePost, awaited: true },
  read: { name: 'read', bodied: false, asks: ASKS.read, isSettled: (view, owner) => isTo(view, owner) && 'read' in view.facts, check: checkMark, decide: decideRead, awaited: true },
  acknowledge: { name: 'acknowledge', bodied: false, asks: ASKS.acknowledge, isSettled: (view, owner) => isTo(view, owner) && view.acknowledged === true, check: checkMark, decide: decideAcknowledgement, awaited: false },
  file: { name: 'file', bodied: true, asks: ASKS.file, isSettled: isInTheLog, check: checkMove, decide: recordsInTheLog(ASKS.file), awaited: true },
  place: { name: 'place', bodied: true, asks: ASKS.place, isSettled: isInTheLog, check: checkIsInThread, decide: recordsInTheLog(ASKS.place), awaited: true, isOfAThread: true },
  finish: { name: 'finish', bodied: false, asks: ASKS.finish, isSettled: isInTheLog, check: checkIsInThread, decide: recordsInTheLog(ASKS.finish), awaited: true, isOfAThread: true },
  reopen: { name: 'reopen', bodied: false, asks: ASKS.reopen, isSettled: isInTheLog, check: checkIsInThread, decide: recordsInTheLog(ASKS.reopen), awaited: true, isOfAThread: true },
};

/**
 * @typedef {{ post: { from: MemberId, to: MemberId } | undefined, facts: ReturnType<typeof import('../unreadable.mjs').heldFacts>,
 *   acknowledged?: boolean, recordedBy?: () => MemberId | undefined, log?: () => import('../records.mjs').RecurringFact[] }} MessageView
 *   what the board's record holds about one message: its sender and recipient, its facts, whether its
 *   recipient's acknowledgement is held, and, each read only where a request rests on it, the member
 *   that recorded the post and the message's log
 * @typedef {object} RecordLookUp the board's record as a decision reads it, by key
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').Post | undefined} post
 *   throws a `BoardRefusal` for a post it holds and cannot read
 * @property {(id: import('../ids.mjs').BoardId) => { from?: MemberId, to?: MemberId, acknowledged: boolean } | undefined} addressed
 *   a post's sender and recipient and whether its acknowledgement is held, read without its text;
 *   without the sender, the recipient or either where it holds the id and cannot say whose
 * @property {(id: import('../ids.mjs').BoardId) => MessageView['facts']} facts the facts held, each
 *   of which a decision asks only whether it is there, so one that cannot be read is a fact all the
 *   same. A decision asks for a post only once `addressed` says its request's member may know of
 *   it, so what cannot be read is told to no one else
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').RecurringFact[]} log the
 *   message's log, in order; throws a `BoardRefusal` where one of it is held and cannot be read
 * @property {(thread: import('../ids.mjs').BoardId, member: MemberId) => boolean} hadPostIn whether a
 *   post from or to the member was ever in the thread, posted there or filed there
 * @property {(owner: MemberId, name: string) => unknown} refusal what the record holds as the refusal
 *   of the request of that name in that member's outbox, undefined for none; a decision asks only
 *   whether there is one, so a refusal that cannot be read decides its request all the same
 * @typedef {{ owner: MemberId, name: string, text?: string, unreadable?: string }} Entry
 *   an outbox entry: its name; its text, which a request of a kind that is its name alone does not
 *   need, or why it could not be taken; and the member whose outbox holds it
 * @typedef {{ outcome: 'recorded', records: object[] } | { outcome: 'acknowledged', id: import('../ids.mjs').BoardId }
 *   | { outcome: 'refused', owner: MemberId, name: string, refusal: BoardRefusal } | { outcome: 'settled' }
 *   | { outcome: 'deferred' }} Decision what to record for one request: its records, its message's
 *   acknowledgement, or its refusal; or nothing, where the record already holds its outcome or it
 *   waits for a later pass
 */

/**
 * Whether the board already holds the outcome of a member's request, so the request is settled and
 * needs no decision: a post is settled once its delivered fact is held and the member posted or
 * recorded it; any attempt at a read once the message's read is held, and at an acknowledgement once its
 * acknowledgement is held, and its recipient is the member; and a request for a fact that can happen
 * again once the member's fact under that attempt's id is held.
 *
 * @param {MessageView} view what the board holds about the message the request names
 * @param {MemberId} owner the member whose outbox holds the request
 * @param {{ fact?: string, attempt?: import('../ids.mjs').BoardId }} asked the request's file name, as `parseRequestFileName` reads it
 * @returns {boolean} false for a request of anything no member may request, and where what it rests on cannot be read
 */
export function isSettled(view, owner, asked) {
  return kindAsking(asked.fact)?.isSettled(view, owner, asked) === true;
}

const isTo = (view, member) => view.post?.to?.equals(member) === true;

function isPostSettled(view, owner) {
  const isTheirs = view.post?.from?.equals(owner) === true || (isTo(view, owner) && readOrNone(view.recordedBy)?.equals(owner) === true);
  return isTheirs && 'delivered' in view.facts;
}

function isInTheLog(view, owner, { attempt }) {
  return readOrNone(view.log)?.some((fact) => fact.id.equals(attempt) && fact.by.equals(owner)) === true;
}

/** What `read` gives; undefined where there is nothing to read, or the board cannot read it, which the decision then says to its member. */
function readOrNone(read) {
  try {
    return read?.();
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

/**
 * Decides one outbox request against the board's record. A request whose outcome the record holds,
 * what it asks for or a refusal of this attempt, is settled. A request from a member the grants do
 * not define is refused with `refuseUnlessDefined`'s reason, which names the grants table that left
 * it out. A post is recorded with its delivered fact when its outbox's owner may address its recipient, which is not
 * retired, with what the adapter verified its sender by, and a reply with its parent's answered
 * fact where the parent holds none, and its parent's read where its sender is the parent's recipient
 * and the parent holds none; a post its writer records for another member, one the grants let it
 * record, is from that member to the writer, delivered and read as it is recorded; a read is recorded, and an
 * acknowledgement decided as its message's, when its outbox's owner is the message's recipient; a
 * move, and a fact about a thread, are recorded as `thread-decisions.mjs` says. Its
 * file's name says its kind; a file that could not be read holds no request. Anything else is
 * refused, to the outbox's owner under the request's name, except a request of a kind nobody waits
 * on, an acknowledgement, which is deferred instead. So is a request the grants would refuse while one of
 * their tables could not be read (`areReadWhole`), as a refusal is final and that table may allow it. Both adapters' forwarders decide by this one
 * rule; what an adapter knows of where a request came from reaches it as `origin`.
 *
 * @param {object} input
 * @param {RecordLookUp} input.record
 * @param {import('../grants.mjs').Grants} input.grants the union of the grants tables
 * @param {Entry} input.entry
 * @param {{ refusal: BoardRefusal } | { verifiedBy: 'os-user' | 'credential' | 'grants-alone' }} input.origin
 *   why the request is not its owner's to make, where the adapter finds it is not, as on the local
 *   board an outbox another user owns; otherwise what the adapter verified its owner by
 * @param {string} input.now the time of the decision, as `Date#toISOString` writes it
 * @returns {Decision}
 */
export function decideRequest({ record, grants, entry, origin, now }) {
  const before = decidedBefore(record, entry);
  if (before.decision !== undefined) return before.decision;
  const judgement = judgementOf({ record, grants, entry, origin });
  if (waitsForLaterPass(judgement)) return { outcome: 'deferred' };
  const refusal = judgement.refusal ?? before.unreadable;
  if (refusal !== undefined) return refusedDecision(entry, refusal);
  try {
    return judgement.kind.decide({ ...judgement.judged, now });
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return areReadWhole(grants) ? refusedDecision(entry, error) : { outcome: 'deferred' };
  }
}

/**
 * What the record says of a request it already holds the outcome of: the decision that records
 * nothing more, or refuses another post under its id; nothing for a request still to decide; and
 * `unreadable`, the refusal of a record that cannot say, which refuses the request only where nothing
 * of its member or its ask does.
 *
 * @returns {{ decision?: Decision, unreadable?: BoardRefusal }}
 */
function decidedBefore(record, entry) {
  try {
    if (!isDecided(record, entry)) return {};
    return { decision: samePostHeld(record, entry) ? { outcome: 'settled' } : refusedDecision(entry, idReused(parseRequestFileName(entry.name).message)) };
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return { unreadable: error };
  }
}

/**
 * Whether a request waits in its outbox for a later pass, as `decideRequest` defers it: one the
 * record does not hold the outcome of that its outbox's owner may not make, of a kind nobody waits on or
 * by grants not read whole. It is judged without a time, as is everything that decides it.
 *
 * @param {{ record: RecordLookUp, grants: import('../grants.mjs').Grants, entry: Entry,
 *   origin: { refusal: BoardRefusal } | { verifiedBy: string } }} input as `decideRequest` takes them
 * @returns {boolean}
 */
export function isDeferred({ record, grants, entry, origin }) {
  return decidedBefore(record, entry).decision === undefined && waitsForLaterPass(judgementOf({ record, grants, entry, origin }));
}

const waitsForLaterPass = ({ kind, refusal, mayBeAllowed }) => refusal !== undefined && (kind?.awaited === false || mayBeAllowed);

/** The decision that refuses an entry's request, to its outbox's owner, with `refusal`. */
export function refusedDecision({ owner, name }, refusal) {
  return { outcome: 'refused', owner, name, refusal };
}

/**
 * The decision of a request the forwarder could not decide: refused, so its member is told, and told
 * it is no fault of the request's. One of a kind nobody waits on is deferred, as `decideRequest` defers it.
 *
 * @param {Entry} entry
 * @param {unknown} fault what was thrown in deciding it, which says whether the board's server did not answer or the forwarder failed
 * @returns {Decision}
 */
export function faultedDecision(entry, fault) {
  return refusedUnlessDeferred(entry, `${isUnanswered(fault) ? "the board's server did not answer what deciding this request asked of it" : "the board's forwarder failed in deciding this request, a fault of the forwarder's that its output says"}; a new request, such as a post under another id, is decided afresh`);
}

/**
 * The decision of a request whose decision the board's record did not take, as where it has no
 * place left for a post: refused as `faultedDecision` refuses, saying that asking again may meet the
 * same until the record is put right, under any id where no place is left, and that a post under
 * another id is taken where the damage is to one message's rows. One of a kind nobody waits on is deferred.
 *
 * @param {Entry} entry
 * @returns {Decision}
 */
export function notTakenDecision(entry) {
  return refusedUnlessDeferred(entry, "the board's record did not take this request's decision, as where it is damaged or has no place left for a post, a fault of the board's that the forwarder's output says; asking again may be refused the same way until the record is put right, as it is under any id where no place is left, while a post under another id is taken where the damage is to one message's rows alone; tell whoever runs the board");
}

function refusedUnlessDeferred(entry, why) {
  if (kindAsking(requestOrUndefined(entry.name)?.fact)?.awaited === false) return { outcome: 'deferred' };
  return refusedDecision(entry, new BoardRefusal('board-failed', why));
}

/**
 * A request judged without a time: its kind, where its name has one, and either the refusal of it, with
 * whether a grants table that could not be read may allow it, or what its kind's `decide` is given besides the time.
 */
function judgementOf({ record, grants, entry, origin }) {
  let kind;
  let mayBeAllowed = false;
  try {
    const asked = parseRequestFileName(entry.name);
    kind = kindNamed(asked, entry.name);
    const request = requestIn(entry, kind);
    mayBeAllowed = !areReadWhole(grants);
    refuseUnlessDefined(grants, entry.owner);
    if (origin.refusal !== undefined) throw origin.refusal;
    const judged = { record, grants, owner: entry.owner, verifiedBy: origin.verifiedBy, id: asked.message, attempt: asked.attempt, request };
    kind.check(judged);
    return { kind, judged };
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return { kind, refusal: error, mayBeAllowed };
  }
}

/**
 * Whether a decided request is for the post the board holds under its id, or is no post request at
 * all: a request for a post the board already holds under its id, with other content, is not the
 * same request settled but a different post, refused `id-reused`.
 */
function samePostHeld(record, { owner, name, text }) {
  const asked = requestOrUndefined(name);
  const held = asked === undefined || asked.fact !== undefined || record.refusal(owner, name) !== undefined ? undefined : record.post(asked.message);
  if (held === undefined) return true;
  try {
    return samePost(held, givenPost(asked.message, owner, parseRequest(text)));
  } catch (error) {
    if (error instanceof BoardRefusal) return true;
    throw error;
  }
}

/**
 * The ids of the messages a request's decision reads from the record: the message its name names,
 * for a post that replies, its parent, and, for a post or a move into a thread, that thread's first
 * post. An adapter whose record is read ahead of a decision reads these; a request whose name or text is not a request's reads none beyond what can be read.
 *
 * @param {{ name: string, text?: string }} entry
 * @returns {import('../ids.mjs').BoardId[]}
 */
export function idsDecisionReads({ name, text }) {
  const asked = requestOrUndefined(name);
  if (asked === undefined) return [];
  if (!kindAsking(asked.fact)?.bodied) return [asked.message];
  try {
    const { replyTo, thread } = parseRequest(text);
    return [asked.message, replyTo, thread].filter((id, index, all) => id !== undefined && all.findIndex((each) => each?.equals(id)) === index);
  } catch (error) {
    if (error instanceof BoardRefusal) return [asked.message];
    throw error;
  }
}

/**
 * @param {string} name a request's file name
 * @returns {import('../ids.mjs').BoardId | undefined} the thread its decision asks whether the
 *   request's member had a post in (`hadPostIn`), for an adapter that reads ahead of a decision;
 *   undefined for a request that is not of a thread
 */
export function threadAskedOf(name) {
  const asked = requestOrUndefined(name);
  return kindAsking(asked?.fact)?.isOfAThread ? asked.message : undefined;
}

/**
 * @param {RecordLookUp} record
 * @param {{ owner: MemberId, name: string }} request an outbox request by its owner and its file's name
 * @returns {boolean} whether the record holds its outcome: the fact it asks for, or a refusal of this attempt
 */
export function isDecided(record, { owner, name }) {
  if (record.refusal(owner, name) !== undefined) return true;
  const asked = requestOrUndefined(name);
  if (asked === undefined) return false;
  const addressed = record.addressed(asked.message);
  return isSettled({
    post: addressed, get facts() { return record.facts(asked.message); }, acknowledged: addressed?.acknowledged,
    recordedBy: () => record.post(asked.message)?.recordedBy, log: () => record.log(asked.message),
  }, owner, asked);
}

/** The kind of request a file's name says it holds. */
function kindNamed(asked, name) {
  const kind = kindAsking(asked.fact);
  if (kind === undefined) throw new BoardRefusal('bad-record', `no request asks the board to hold ${JSON.stringify(asked.fact)}, as ${name} says`);
  return kind;
}

/** The request an outbox entry holds, where its file could be taken and is of the kind its name says. */
function requestIn(entry, kind) {
  if (entry.unreadable !== undefined) throw new BoardRefusal('bad-record', `the request ${entry.name} holds nothing the board can read: ${entry.unreadable}`);
  if (!kind.bodied) return Object.freeze({ kind: kind.name });
  const request = parseRequest(entry.text);
  if (KINDS[request.kind] !== kind) {
    throw new BoardRefusal('bad-record', `a ${request.kind} request is named for ${kind.asks === undefined ? 'its post\'s id' : `its message, ${KINDS[request.kind].asks} and an attempt`}, not ${entry.name}`);
  }
  return request;
}

/** @returns {object | undefined} the kind of request whose name asks for `asks` */
export function kindAsking(asks) {
  return Object.values(KINDS).find((kind) => kind.asks === asks);
}

function checkPost({ record, grants, owner, id, request }) {
  const given = givenPost(id, owner, request);
  const held = record.addressed(id);
  if (request.recordFrom !== undefined) refuseUnlessMayRecord(grants, owner, request);
  else refuseUnlessTaken({ from: owner, to: request.to, mayAddress: mayPost(grants, owner, request.to), successor: successorOf(grants, request.to), isHeld: held !== undefined });
  if (held === undefined) {
    if (request.attachments !== undefined) refuseUnlessAttached({ post: id, files: filesOf(grants, request.to), attachments: request.attachments });
    if (request.thread !== undefined) refuseUnlessMayJoin(record, request.thread, { id, ...given });
    return;
  }
  const isTheirs = held.from?.equals(given.from) === true && held.to?.equals(given.to) === true;
  if (!isTheirs || !samePost(record.post(id), given)) throw idReused(id);
}

/** A member records only what a member its grants list said, and only what it said to the recorder itself. */
function refuseUnlessMayRecord(grants, recorder, { recordFrom, to }) {
  if (!mayRecord(grants, recorder, recordFrom)) throw new BoardRefusal('not-granted', `${recorder} may not record posts from ${recordFrom}`);
  if (!to.equals(recorder)) throw new BoardRefusal('not-granted', `${recorder} may record a post from ${recordFrom} to itself alone, not to ${to}`);
}

function decidePost({ record, grants, owner, verifiedBy, id, request, now }) {
  const { recordedBy, ...given } = givenPost(id, owner, request);
  const isRecorded = recordedBy !== undefined;
  const threadOf = (parent) => (isShownTo(grants, owner, record.addressed(parent)) ? currentThread(record.post(parent), record.log(parent)) : undefined);
  const post = newPost({ id, ...given, recordedBy, verifiedBy: isRecorded ? 'recorded' : verifiedBy, stamp: stampFor(grants, given.from, given.to), at: now, threadOf });
  const facts = ['delivered', ...(isRecorded ? ['read'] : [])].map((fact) => newFact({ fact, about: id, by: owner, at: now }));
  return { outcome: 'recorded', records: [post, ...facts, ...factsAboutTheParent(record, post)] };
}

/**
 * The facts a reply records about its parent, each where the parent holds none of its kind, and each
 * by the reply's sender at the reply's time, as a row saying whether a reply records it (`isRecordedBy`):
 * - `answered`: any reply, which its sender is shown, so a message is answered once, by its first reply.
 * - `read`: a reply by the parent's recipient, as a member replies only to a message it was shown; none
 *   where the record cannot say whom the parent was sent to.
 * They are recorded in the reply's own decision, so no reader sees a message answered by its
 * recipient and not read.
 */
const FACTS_A_REPLY_RECORDS = Object.freeze([
  Object.freeze({ fact: 'answered', isRecordedBy: () => true }),
  Object.freeze({ fact: 'read', isRecordedBy: (parent, post) => parent?.to?.equals(post.from) === true }),
]);

function factsAboutTheParent(record, post) {
  if (post.replyTo === undefined) return [];
  const parent = record.addressed(post.replyTo);
  const held = record.facts(post.replyTo);
  return FACTS_A_REPLY_RECORDS.filter(({ fact, isRecordedBy }) => !(fact in held) && isRecordedBy(parent, post))
    .map(({ fact }) => newFact({ fact, about: post.replyTo, by: post.from, at: post.at }));
}

function checkMark({ record, grants, owner, id }) {
  refuseMarkUnlessRecipient(grants, owner, record.addressed(id), id);
}

function decideRead({ owner, id, now }) {
  return { outcome: 'recorded', records: [newFact({ fact: 'read', about: id, by: owner, at: now })] };
}

function decideAcknowledgement({ id }) {
  return { outcome: 'acknowledged', id };
}

/** @returns {object | undefined} what a request's name asks, or undefined for a name no request has */
export function requestOrUndefined(name) {
  try {
    return parseRequestFileName(name);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}
