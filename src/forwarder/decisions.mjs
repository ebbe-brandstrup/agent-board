import { refuseUnlessMayAddress } from '../addressing.mjs';
import { mayPost, mayShow, refuseUnlessDefined } from '../grants.mjs';
import { newFact, newPost } from '../records.mjs';
import { BoardRefusal, ofOneMessage } from '../refusal.mjs';
import { ASKS, parseRequest, parseRequestFileName } from './requests.mjs';

/**
 * Each kind of outbox request, as one row:
 * - `asks`: what its file's name says it asks the board to hold about its message; none for a post.
 * - `settledBy`: the member whose outbox must hold it, and whether the board already holds what it asks for.
 * - `check`: the refusals it gets from its outbox's owner, judged without a time.
 * - `decide`: the decision it gets from its outbox's owner once `check` has passed, at a time.
 * - `name`: the name of its kind, which its file's text states.
 * - `bodied`: whether its file's text holds fields the decision needs; a request without is its
 *   file's name alone, decided without its text.
 * - `awaited`: whether its writer waits for its outcome. A request nobody waits on is never refused,
 *   since no one would hear of it: what would refuse it leaves it in its outbox for a later pass.
 */
const KINDS = {
  post: { name: 'post', bodied: true, asks: ASKS.post, settledBy: { member: 'from', holds: (view) => view.facts.delivered !== undefined }, check: checkPost, decide: decidePost, awaited: true },
  read: { name: 'read', bodied: false, asks: ASKS.read, settledBy: { member: 'to', holds: (view) => view.facts.read !== undefined }, check: checkMark, decide: decideRead, awaited: true },
  acknowledge: { name: 'acknowledge', bodied: false, asks: ASKS.acknowledge, settledBy: { member: 'to', holds: (view) => view.acknowledged === true }, check: checkMark, decide: decideAcknowledgement, awaited: false },
};

/**
 * @typedef {{ post: { from: MemberId, to: MemberId } | undefined, facts: { delivered?: string, read?: string,
 *   answered?: string }, acknowledged?: boolean }} MessageView what the board's record holds about one
 *   message: its sender and recipient, its facts, and whether its recipient's acknowledgement is held
 * @typedef {object} RecordLookUp the board's record as a decision reads it, by key
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').Post | undefined} post
 *   throws a `BoardRefusal` for a post it holds and cannot read
 * @property {(id: import('../ids.mjs').BoardId) => { from?: MemberId, to?: MemberId, acknowledged: boolean } | undefined} addressed
 *   a post's sender and recipient and whether its acknowledgement is held, read without its text;
 *   with neither sender nor recipient for an id it holds and cannot say whose
 * @property {(id: import('../ids.mjs').BoardId) => MessageView['facts']} facts throws as `post` does.
 *   A decision asks for a post or its facts only once `addressed` says its request's member may know
 *   of them, so what cannot be read is told to no one else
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
 * needs no decision: a post is settled once its delivered fact is held and its sender is the
 * member; any attempt at a read once the message's read is held, and at an acknowledgement once its
 * acknowledgement is held, and its recipient is the member.
 *
 * @param {MessageView} view what the board holds about the message the request names
 * @param {MemberId} owner the member whose outbox holds the request
 * @param {{ fact?: string }} asked the request's file name, as `parseRequestFileName` reads it
 * @returns {boolean} false for a request of anything no member may request
 */
export function isSettled(view, owner, asked) {
  const rule = kindAsking(asked.fact)?.settledBy;
  return rule !== undefined && view.post?.[rule.member]?.equals(owner) === true && rule.holds(view);
}

/**
 * Decides one outbox request against the board's record. A request whose outcome the record holds,
 * what it asks for or a refusal of this attempt, is settled. A request from a member the grants do
 * not define is refused with `refuseUnlessDefined`'s reason, which names the grants table that left
 * it out. A post is recorded with its delivered fact when its outbox's owner may address its
 * recipient, with what the adapter verified its sender by; a read is recorded, and an
 * acknowledgement decided as its message's, when its outbox's owner is the message's recipient. Its
 * file's name says its kind; a file that could not be read holds no request. Anything else is
 * refused, to the outbox's owner under the request's name, except a request of a kind nobody waits
 * on, an acknowledgement, which is deferred instead. Both adapters' forwarders decide by this one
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
    return refusedDecision(entry, error);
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
 * record does not hold the outcome of, of a kind nobody waits on, that its outbox's owner may not
 * make. It is judged without a time, as is everything that decides it.
 *
 * @param {{ record: RecordLookUp, grants: import('../grants.mjs').Grants, entry: Entry,
 *   origin: { refusal: BoardRefusal } | { verifiedBy: string } }} input as `decideRequest` takes them
 * @returns {boolean}
 */
export function isDeferred({ record, grants, entry, origin }) {
  return decidedBefore(record, entry).decision === undefined && waitsForLaterPass(judgementOf({ record, grants, entry, origin }));
}

const waitsForLaterPass = ({ kind, refusal }) => refusal !== undefined && kind?.awaited === false;

/** The decision that refuses an entry's request, to its outbox's owner, with `refusal`. */
export function refusedDecision({ owner, name }, refusal) {
  return { outcome: 'refused', owner, name, refusal };
}

/**
 * A request judged without a time: its kind, where its name has one, and either the refusal of it
 * or what its kind's `decide` is given besides the time.
 */
function judgementOf({ record, grants, entry, origin }) {
  let kind;
  try {
    const asked = parseRequestFileName(entry.name);
    kind = kindNamed(asked, entry.name);
    const request = requestIn(entry, kind);
    refuseUnlessDefined(grants, entry.owner);
    if (origin.refusal !== undefined) throw origin.refusal;
    const judged = { record, grants, owner: entry.owner, verifiedBy: origin.verifiedBy, id: asked.message, request };
    kind.check(judged);
    return { kind, judged };
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return { kind, refusal: error };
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
    return samePost(held, { from: owner, request: parseRequest(text) });
  } catch (error) {
    if (error instanceof BoardRefusal) return true;
    throw error;
  }
}

/**
 * The ids of the messages a request's decision reads from the record: the message its name names,
 * and, for a post that replies, its parent. An adapter whose record is read ahead of a decision
 * reads these; a request whose name or text is not a request's reads none beyond what can be read.
 *
 * @param {{ name: string, text?: string }} entry
 * @returns {import('../ids.mjs').BoardId[]}
 */
export function idsDecisionReads({ name, text }) {
  const asked = requestOrUndefined(name);
  if (asked === undefined) return [];
  if (!kindAsking(asked.fact)?.bodied) return [asked.message];
  try {
    const { replyTo } = parseRequest(text);
    return replyTo === undefined ? [asked.message] : [asked.message, replyTo];
  } catch (error) {
    if (error instanceof BoardRefusal) return [asked.message];
    throw error;
  }
}

/**
 * The rule for what a member learns of a message by its id: the message, where the grants let it
 * read it, and otherwise exactly what it learns of an id the board does not hold, so a member cannot
 * tell a message it may not read from no message at all.
 *
 * @param {Map<string, object>} grants
 * @param {MemberId} reader
 * @param {{ from: MemberId, to: MemberId } | undefined} post the message, or undefined where the board does not hold it
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @returns {{ from: MemberId, to: MemberId }} the message
 * @throws {BoardRefusal} `unknown-message` where the board does not hold it or the reader may not read it
 */
export function messageShownTo(grants, reader, post, id) {
  if (!isShownTo(grants, reader, post)) throw noMessage(id);
  return post;
}

/**
 * Whether the board holds a message and the reader may read it: its recipient or sender, or
 * granted its sender's traffic; one the board cannot say who it is between is shown to no one.
 * Every answer about a message by its id, a reply's parent
 * included, is given as for no message where this is false.
 *
 * @param {Map<string, object>} grants
 * @param {MemberId} reader
 * @param {{ from: MemberId, to: MemberId } | undefined} post
 * @returns {boolean}
 */
export function isShownTo(grants, reader, post) {
  return post?.to !== undefined && mayShow(grants, reader, post);
}

/**
 * The facts of a message as a reader is shown them: its facts, where the grants let the reader read
 * it, and otherwise none, exactly as for a message the board does not hold.
 *
 * @param {Map<string, object>} grants
 * @param {MemberId} reader
 * @param {RecordLookUp} record
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @returns {MessageView['facts']}
 */
export function factsShownTo(grants, reader, record, id) {
  return isShownTo(grants, reader, record.addressed(id)) ? record.facts(id) : {};
}

/** The answer about an id the board does not hold, or one the asker may not read. */
export function noMessage(id) {
  return ofOneMessage(new BoardRefusal('unknown-message', `the board holds no message ${id}`));
}

/**
 * The rule for who may mark a message read, or acknowledge it: its recipient alone.
 *
 * @param {{ to: MemberId } | undefined} post the message as the reader is shown it (`messageShownTo`),
 *   or undefined where the board does not hold it
 * @param {MemberId} reader
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @throws {BoardRefusal} `unknown-message` where there is no message; `not-granted` where the reader
 *   may read it and it was sent to someone else
 */
export function refuseUnlessRecipient(post, reader, id) {
  if (post === undefined) throw noMessage(id);
  if (!post.to.equals(reader)) throw ofOneMessage(new BoardRefusal('not-granted', `${id} is not a message the board delivered to ${reader}`));
}

/**
 * The rule for who may mark a message read, or acknowledge it, under the grants: its recipient
 * alone, where the grants show it the message (`messageShownTo`).
 *
 * @param {Map<string, object>} grants
 * @param {MemberId} reader
 * @param {{ from: MemberId, to: MemberId } | undefined} post the message, or undefined where the board does not hold it
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @throws {BoardRefusal} `unknown-message` where the board does not hold it or the reader may not
 *   read it; `not-granted` where the reader may read it and it was sent to someone else
 */
export function refuseMarkUnlessRecipient(grants, reader, post, id) {
  refuseUnlessRecipient(messageShownTo(grants, reader, post, id), reader, id);
}

/**
 * @param {RecordLookUp} record
 * @param {{ owner: MemberId, name: string }} request an outbox request by its owner and its file's name
 * @returns {boolean} whether the record holds its outcome: the fact it asks for, or a refusal of this attempt
 * @throws {BoardRefusal} where the record cannot say, and the message is the member's to ask about
 */
export function isDecided(record, { owner, name }) {
  if (record.refusal(owner, name) !== undefined) return true;
  const asked = requestOrUndefined(name);
  if (asked === undefined) return false;
  const addressed = record.addressed(asked.message);
  return isSettled({ post: addressed, get facts() { return record.facts(asked.message); }, acknowledged: addressed?.acknowledged }, owner, asked);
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
  refuseUnlessMayAddress(owner, request.to, mayPost(grants, owner, request.to));
  const held = record.addressed(id);
  if (held === undefined) return;
  const isTheirs = held.from?.equals(owner) === true;
  if (!isTheirs || !samePost(record.post(id), { from: owner, request })) throw idReused(id);
}

function decidePost({ record, grants, owner, verifiedBy, id, request, now }) {
  const threadOf = (parent) => (isShownTo(grants, owner, record.addressed(parent)) ? record.post(parent).thread : undefined);
  const post = newPost({ id, from: owner, to: request.to, text: request.text, verifiedBy, replyTo: request.replyTo, at: now, threadOf });
  return { outcome: 'recorded', records: [post, newFact({ fact: 'delivered', about: id, by: owner, at: now }), ...answeredBy(record, post)] };
}

/**
 * Whether a post the board holds is the post a sender's request asks for: the same sender,
 * recipient, parent and text. A post given again under its id is the same post; only the same.
 *
 * @param {import('../records.mjs').Post} post
 * @param {{ from: MemberId, request: import('./requests.mjs').PostRequest }} asked
 * @returns {boolean}
 */
export function samePost(post, { from, request }) {
  const sameParent = post.replyTo === undefined ? request.replyTo === undefined : request.replyTo !== undefined && post.replyTo.equals(request.replyTo);
  return post.from.equals(from) && post.to.equals(request.to) && post.text === request.text && sameParent;
}

/** The refusal of a post under an id the board holds for a different post, which names nothing of that post. */
export function idReused(id) {
  return new BoardRefusal('id-reused', `the board holds a different post under the id ${id}; post again under another id, or under this id with the same sender, recipient, parent and text`);
}

/** A reply's answered fact about its parent, which its sender is shown: none where the parent is already answered, so a message is answered once, by its first reply. */
function answeredBy(record, post) {
  if (post.replyTo === undefined) return [];
  if (record.facts(post.replyTo).answered !== undefined) return [];
  return [newFact({ fact: 'answered', about: post.replyTo, by: post.from, at: post.at })];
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
