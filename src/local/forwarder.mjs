import { BoardRefusal } from '../refusal.mjs';
import { decideRequest as decideByTheRule, kindAsking, requestOrUndefined } from '../forwarder/decisions.mjs';
import { membersFolderRefusal } from './folder-owner.mjs';

export { isDecided, isSettled, isShownTo, messageShownTo, refuseUnlessRecipient, requestOrUndefined } from '../forwarder/decisions.mjs';

/**
 * Decides one request from a local outbox by the board's one rule (`decideRequest` in
 * `../forwarder/decisions.mjs`), hearing it only from an outbox that is its owner's: where the
 * owner's grants entry names a user, an outbox that user owns.
 *
 * @param {{ record: object, grants: Map<string, object> | BoardRefusal, userIds: Map<string, number>,
 *   entry: { owner: import('../member-id.mjs').MemberId, uid: number, name: string, text?: string, unreadable?: string }, now: string }} input
 * @returns {import('../forwarder/decisions.mjs').Decision}
 */
export function decideRequest({ record, grants, userIds, entry, now }) {
  const outsider = grants instanceof BoardRefusal ? undefined : membersFolderRefusal({ grants, userIds, member: entry.owner, uid: entry.uid, what: 'the outbox' });
  return decideByTheRule({ record, grants, entry, outsider, now });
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
