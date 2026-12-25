import { BoardRefusal } from '../refusal.mjs';
import { BUCKETS } from './layout.mjs';
import { isLive } from './stream-views.mjs';
import { addressOrUndefined } from './unread-walk.mjs';

/** What the subject of every entry in the `unread` bucket begins with, before its key. */
export const UNREAD_PREFIX = `$KV.${BUCKETS.unread}.`;

/**
 * The address of the message an entry of the `unread` bucket is of, as its member reads it.
 *
 * @param {{ subject: string }} entry as a listing of the bucket gives it
 * @returns {object | undefined} undefined for an entry that marks its key removed, or whose key names no message
 */
export function waitingAddressOf(entry) {
  return isLive(entry) ? addressOrUndefined(entry.subject.slice(UNREAD_PREFIX.length)) : undefined;
}

/**
 * The message an entry of the `unread` bucket is of, as a forwarder reads it: from the entry's key alone.
 *
 * @param {{ subject: string }} entry
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault told of an entry whose key names no message
 * @returns {{ id: import('../ids.mjs').BoardId, to: import('../member-id.mjs').MemberId, address: object } | undefined}
 *   undefined for such an entry
 */
export function messageOfEntry({ subject }, sayFault) {
  const address = addressOrUndefined(subject.slice(UNREAD_PREFIX.length));
  if (address !== undefined) return { id: address.id, to: address.to, address };
  sayFault(subject, new BoardRefusal('bad-record', 'its key names no message'));
  return undefined;
}
