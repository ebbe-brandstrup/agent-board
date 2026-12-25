import { decideRequest as decideByTheRule, isDeferred as isDeferredByTheRule, kindAsking, requestOrUndefined } from '../forwarder/decisions.mjs';
import { membersFolderRefusal, outboxOrigin } from './folder-owner.mjs';

export { isDecided, isSettled, requestOrUndefined } from '../forwarder/decisions.mjs';
export { factsShownTo, isShownTo, messageShownTo, refuseMarkUnlessRecipient } from '../forwarder/message-shown.mjs';

/**
 * Decides one request from a local outbox by the board's one rule (`decideRequest` in
 * `../forwarder/decisions.mjs`), hearing it only from an outbox that is its owner's (`outboxOrigin`):
 * where the owner's grants entry names a user, an outbox that user owns; where it names none, any
 * outbox. The post records what that verified its sender by.
 *
 * @param {{ record: object, grants: import('../grants.mjs').Grants, userIds: Map<string, number>,
 *   entry: { owner: import('../member-id.mjs').MemberId, uid: number, name: string, text?: string, unreadable?: string }, now: string }} input
 * @returns {import('../forwarder/decisions.mjs').Decision}
 */
export function decideRequest({ record, grants, userIds, entry, now }) {
  return decideByTheRule({ record, grants, entry, origin: originOf({ grants, userIds, entry }), now });
}

/**
 * Whether a request from a local outbox waits for a later pass, as `decideRequest` defers it, by the
 * board's one rule (`isDeferred` in `../forwarder/decisions.mjs`), judged without a time.
 *
 * @param {{ record: object, grants: import('../grants.mjs').Grants, userIds: Map<string, number>,
 *   entry: { owner: import('../member-id.mjs').MemberId, uid: number, name: string, text?: string, unreadable?: string } }} input
 * @returns {boolean}
 */
export function isDeferred({ record, grants, userIds, entry }) {
  return isDeferredByTheRule({ record, grants, entry, origin: originOf({ grants, userIds, entry }) });
}

const originOf = ({ grants, userIds, entry }) => outboxOrigin({ grants, userIds, member: entry.owner, uid: entry.uid });

/**
 * The names in a member's outbox that a pass decides. Where the outbox is the member's by the rule of
 * `membersFolderRefusal`, every one. Where it is not, only those of a kind whose writer waits on its
 * outcome, which are refused; a request of a kind nobody waits on would only be deferred, so it is
 * left in place unread, and a backlog of them costs a pass nothing but its listing.
 *
 * @param {{ grants: import('../grants.mjs').Grants, userIds: Map<string, number>, owner: MemberId,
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
 * @param {{ record: RecordLookUp, grants: import('../grants.mjs').Grants, userIds: Map<string, number>,
 *   entry: { owner: MemberId, uid: number, name: string } }} input
 * @returns {'nothing' | 'file' | 'text'}
 */
export function whatToTake({ record, grants, userIds, entry }) {
  const kind = kindAsking(requestOrUndefined(entry.name)?.fact);
  if (kind?.bodied) return 'text';
  if (isDeferred({ record, grants, userIds, entry })) return 'nothing';
  return 'file';
}
