import { mayPost } from '../grants.mjs';
import { newFact, newPost } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { membersFolderRefusal } from './folder-owner.mjs';
import { ASKS, parseRequest, parseRequestFileName } from './requests.mjs';

/**
 * Each kind of outbox request, as one row:
 * - `asks`: what its file's name says it asks the board to hold about its message; none for a post.
 * - `settledBy`: the member whose outbox must hold it, and whether the board already holds what it asks for.
 * - `decide`: the decision it gets from its outbox's owner.
 * - `name`: the name of its kind, which its file's text states.
 * - `bodied`: whether its file's text holds fields the decision needs; a request without is its
 *   file's name alone, decided without its text.
 * - `awaited`: whether its writer waits for its outcome. A request nobody waits on is never refused,
 *   since no one would hear of it: what would refuse it leaves it in its outbox for a later pass.
 */
const KINDS = {
  post: { name: 'post', bodied: true, asks: ASKS.post, settledBy: { member: 'from', holds: (view) => view.facts.delivered !== undefined }, decide: decidePost, awaited: true },
  read: { name: 'read', bodied: false, asks: ASKS.read, settledBy: { member: 'to', holds: (view) => view.facts.read !== undefined }, decide: decideRead, awaited: true },
  acknowledge: { name: 'acknowledge', bodied: false, asks: ASKS.acknowledge, settledBy: { member: 'to', holds: (view) => view.acknowledged === true }, decide: decideAcknowledgement, awaited: false },
};

/**
 * @typedef {{ post: { from: MemberId, to: MemberId } | undefined, facts: { delivered?: string, read?: string,
 *   answered?: string }, acknowledged?: boolean }} MessageView what the board's record holds about one
 *   message: its sender and recipient, its facts, and whether its recipient's acknowledgement is held
 * @typedef {object} RecordLookUp the board's record as a decision reads it, by key
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').Post | undefined} post
 * @property {(id: import('../ids.mjs').BoardId) => { from: MemberId, to: MemberId, acknowledged: boolean } | undefined} addressed
 *   a post's sender and recipient and whether its acknowledgement is held, read without its text
 * @property {(id: import('../ids.mjs').BoardId) => MessageView['facts']} facts
 * @property {(owner: MemberId, name: string) => BoardRefusal | undefined} refusal the refusal
 *   recorded for the request of that name in that member's outbox
 * @typedef {{ owner: MemberId, uid: number, name: string, text?: string, unreadable?: string }} Entry
 *   an outbox entry: its file's name; its text, which a request of a kind that is its name alone
 *   does not need, or why its file could not be taken; the member whose outbox holds it, and the
 *   operating-system user id that owns the outbox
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
  return rule !== undefined && view.post?.[rule.member].equals(owner) === true && rule.holds(view);
}

/**
 * Decides one outbox request against the board's record. A request whose outcome the record holds,
 * what it asks for or a refusal of this attempt, is settled. A post is recorded with its delivered
 * fact when its outbox's owner may address its recipient; a read is recorded, and an acknowledgement
 * decided as its message's, when its outbox's owner is the message's recipient. Where the owner's
 * grants entry names a user, a request is heard only from an outbox that user owns. Its file's
 * name says its kind; a file that could not be read holds no request. Anything else is refused, to
 * the outbox's owner under the request's name, except a request of a kind nobody waits on, an
 * acknowledgement, which is deferred instead.
 *
 * @param {object} input
 * @param {RecordLookUp} input.record
 * @param {Map<string, object> | BoardRefusal} input.grants the union of the grants tables, or the
 *   refusal they were read with
 * @param {Map<string, number>} input.userIds the user id of each user the grants name, where found
 * @param {Entry} input.entry
 * @param {string} input.now the time of the decision, as `Date#toISOString` writes it
 * @returns {Decision}
 */
export function decideRequest({ record, grants, userIds, entry, now }) {
  if (isDecided(record, entry)) return { outcome: 'settled' };
  let kind;
  try {
    const asked = parseRequestFileName(entry.name);
    kind = kindNamed(asked, entry.name);
    const request = requestIn(entry, kind);
    const outsider = membersFolderRefusal({ grants, userIds, member: entry.owner, uid: entry.uid, what: 'the outbox' });
    if (outsider !== undefined) throw outsider;
    return kind.decide({ record, grants, owner: entry.owner, id: asked.message, request, now });
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    if (kind?.awaited === false) return { outcome: 'deferred' };
    return { outcome: 'refused', owner: entry.owner, name: entry.name, refusal: error };
  }
}

/**
 * The names in a member's outbox that a pass decides. Where the outbox is the member's by the rule of
 * `membersFolderRefusal`, every one. Where it is not, only those of a kind whose writer waits on its
 * outcome, which are refused; a request of a kind nobody waits on would only be deferred, so it is
 * left in place unread, and a backlog of them costs a pass nothing but its listing.
 *
 * @param {{ grants: Map<string, object> | BoardRefusal, userIds: Map<string, number>, owner: MemberId,
 *   uid: number, names: string[] }} input the outbox's member, its owning user id and its file names
 * @returns {string[]}
 */
export function namesToDecide({ grants, userIds, owner, uid, names }) {
  if (membersFolderRefusal({ grants, userIds, member: owner, uid, what: 'the outbox' }) === undefined) return names;
  return names.filter((name) => kindAsking(requestOrUndefined(name)?.fact)?.awaited !== false);
}

/**
 * How much of a request's file its decision needs, judged from its name and the record alone:
 * `'nothing'` for a request of a kind nobody waits on that would only wait, which is left in its
 * outbox without its file being opened; `'text'` for one whose text holds fields; `'file'` for one
 * that is its name, whose file is only checked.
 *
 * @param {{ record: RecordLookUp, grants: Map<string, object> | BoardRefusal, userIds: Map<string, number>,
 *   entry: { owner: MemberId, uid: number, name: string }, now: string }} input
 * @returns {'nothing' | 'file' | 'text'}
 */
export function whatToTake({ record, grants, userIds, entry, now }) {
  const kind = kindAsking(requestOrUndefined(entry.name)?.fact);
  if (kind?.bodied) return 'text';
  if (kind !== undefined && decideRequest({ record, grants, userIds, entry, now }).outcome === 'deferred') return 'nothing';
  return 'file';
}

/**
 * The rule for who may mark a message read, or acknowledge it: its recipient alone.
 *
 * @param {object | undefined} post the message, or undefined where the board does not hold it
 * @param {MemberId} reader
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @throws {BoardRefusal} `unknown-message` where the board does not hold the message; `not-granted`
 *   where it was sent to someone else
 */
export function refuseUnlessRecipient(post, reader, id) {
  if (post === undefined) throw new BoardRefusal('unknown-message', `the board holds no message ${id}`);
  if (!post.to.equals(reader)) throw new BoardRefusal('not-granted', `${id} is not a message the board delivered to ${reader}`);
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
  return isSettled({ post: addressed, facts: record.facts(asked.message), acknowledged: addressed?.acknowledged }, owner, asked);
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

function kindAsking(asks) {
  return Object.values(KINDS).find((kind) => kind.asks === asks);
}

function decidePost({ record, grants, owner, id, request, now }) {
  if (!mayPost(grants, owner, request.to)) throw new BoardRefusal('not-granted', `${owner} may not post to ${request.to}`);
  const recorded = record.post(id);
  if (recorded !== undefined && !recorded.from.equals(owner)) throw new BoardRefusal('bad-record', `the id ${id} is already the id of a post from ${recorded.from}`);
  const threadOf = (parent) => record.post(parent)?.thread;
  const post = newPost({ id, from: owner, to: request.to, text: request.text, replyTo: request.replyTo, at: now, threadOf });
  return { outcome: 'recorded', records: [post, newFact({ fact: 'delivered', about: id, by: owner, at: now })] };
}

function decideRead({ record, owner, id, now }) {
  refuseUnlessRecipient(record.addressed(id), owner, id);
  return { outcome: 'recorded', records: [newFact({ fact: 'read', about: id, by: owner, at: now })] };
}

function decideAcknowledgement({ record, owner, id }) {
  refuseUnlessRecipient(record.addressed(id), owner, id);
  return { outcome: 'acknowledged', id };
}

function requestOrUndefined(name) {
  try {
    return parseRequestFileName(name);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}
