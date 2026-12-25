import { mayRecord } from '../grants.mjs';
import { newRecurringFact } from '../records.mjs';
import { BoardRefusal, ofOneMessage } from '../refusal.mjs';
import { messageShownTo } from './message-shown.mjs';

/**
 * Who may put a post in a thread, move it, or say something of a thread, and the fact that records
 * it. A thread is its first post's id, so a fact about a thread is one about that post.
 *
 * @typedef {import('../ids.mjs').BoardId} BoardId
 * @typedef {import('../member-id.mjs').MemberId} MemberId
 * @typedef {import('./decisions.mjs').RecordLookUp} RecordLookUp
 * @typedef {{ record: RecordLookUp, grants: import('../grants.mjs').Grants, owner: MemberId, id: BoardId, attempt: BoardId, request: object }} Asked
 *   a request, as `decideRequest` judges one: the record, the grants, the member that makes it, the
 *   message or thread it is about, its attempt's id, and its fields
 */

/**
 * Refuses a post between `from` and `to` in a thread neither of them is in the first post of. The
 * refusal is the one of a thread the board does not hold, whatever is there: a thread between two
 * others, or a post that heads no thread, as a reply does not.
 *
 * @param {RecordLookUp} record
 * @param {BoardId} thread
 * @param {{ id: BoardId, from: MemberId, to: MemberId }} post one whose id is the thread's heads it
 * @throws {BoardRefusal} `unknown-thread`
 */
export function refuseUnlessMayJoin(record, thread, { id, from, to }) {
  if (thread.equals(id)) return;
  const first = record.addressed(thread);
  const isBetweenThem = [first?.from, first?.to].some((member) => member?.equals(from) || member?.equals(to));
  if (!isBetweenThem || !headsAThread(record, thread)) throw noThread(thread);
}

/** Whether a post was posted into a thread of its own, or filed into one, which stays a thread when the post moves on. */
function headsAThread(record, id) {
  return record.post(id).thread.equals(id) || record.log(id).some((fact) => fact.fact === 'filed' && fact.thread.equals(id));
}

/**
 * Refuses a move of a post by a member that may not make it, or into a thread the post may not
 * join. A post is moved by its sender, by the member that recorded it, and by its recipient where
 * its sender may record what that recipient says, as an agent may its owner: whoever a member keeps
 * threads for puts that member's posts in order.
 *
 * @param {Asked} asked
 * @throws {BoardRefusal} `unknown-message` for a post the member may not read; `not-granted`;
 *   `unknown-thread`
 */
export function checkMove({ record, grants, owner, id, request }) {
  messageShownTo(grants, owner, record.addressed(id), id);
  const post = record.post(id);
  if (!mayMove(grants, owner, post)) throw ofOneMessage(new BoardRefusal('not-granted', `${owner} may not move ${id}, which it neither posted nor recorded, and whose sender may not record ${owner}`));
  refuseUnlessMayJoin(record, request.thread, post);
}

function mayMove(grants, mover, { from, to, recordedBy }) {
  return from.equals(mover) || recordedBy?.equals(mover) === true || (to.equals(mover) && mayRecord(grants, from, mover));
}

/**
 * @param {Asked} asked
 * @throws {BoardRefusal} `unknown-thread` where no post from or to the member was ever in the thread
 */
export function checkIsInThread({ record, owner, id }) {
  if (!record.hadPostIn(id, owner)) throw noThread(id);
}

/**
 * @param {string} fact one of the kinds that can happen again
 * @returns {(asked: Asked & { now: string }) => import('./decisions.mjs').Decision} the decision that records it, next in its message's log
 */
export function recordsInTheLog(fact) {
  return ({ record, owner, id, attempt, request: { kind, ...fields }, now }) => {
    const number = (record.log(id).at(-1)?.number ?? 0) + 1;
    return { outcome: 'recorded', records: [newRecurringFact({ id: attempt, number, fact, about: id, by: owner, at: now, ...fields })] };
  };
}

/** The answer about a thread the board does not hold, or one the asker is not in. */
export function noThread(thread) {
  return new BoardRefusal('unknown-thread', `the board holds no thread ${thread}`);
}
